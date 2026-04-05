import { getDatabase } from "../../db/connection.js";
import {
  claimDueRecognitionJob,
  markRecognitionJobFailed,
  markRecognitionJobSucceeded,
  RECOGNITION_RETRY_BACKOFF_SECONDS,
  recoverRecognitionJobsAfterRestart,
  reconcileTerminalRecognitionJobs,
  scheduleRecognitionJobRetry
} from "./queue-repository.js";
import {
  executeRecognitionAttempt,
  markRecognitionAttemptFailed
} from "./service.js";
import { getRuntimeLlmSettings } from "../settings/repository.js";
import {
  OPENAI_COMPATIBLE_REQUEST_TIMEOUT_MS,
  OPENAI_COMPATIBLE_RETRY_TIMEOUT_MS
} from "./llm-adapter.js";

const POLL_IDLE_MS = 500;
const SQLITE_BUSY_RETRY_MS = 250;
const WORKER_RECOVERY_RETRY_MS = 1000;
const WORKER_CONCURRENCY = 10;

let workerStarted = false;

const sleep = async (milliseconds: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });
};

const toIsoAfterSeconds = (seconds: number): string => {
  return new Date(Date.now() + seconds * 1000).toISOString();
};

const resolveBackoffSeconds = (executionAttempts: number): number => {
  const index = Math.max(0, Math.min(executionAttempts - 1, RECOGNITION_RETRY_BACKOFF_SECONDS.length - 1));
  return RECOGNITION_RETRY_BACKOFF_SECONDS[index] ?? RECOGNITION_RETRY_BACKOFF_SECONDS[0];
};

const isSqliteBusyError = (error: unknown): boolean => {
  if (!(error instanceof Error)) {
    return false;
  }

  return /database is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(error.message);
};

const runWorkerLoop = async (): Promise<void> => {
  const database = getDatabase();
  const recovery = recoverRecognitionJobsAfterRestart(database);
  const workerConcurrency = WORKER_CONCURRENCY;
  console.log(
    `[worker] embedded startup recovery complete recoveredRunning=${recovery.recoveredRunning} reconciledTerminal=${recovery.reconciledTerminal} concurrency=${workerConcurrency}`
  );

  let nextAllowedRunAt = 0;
  let rateLimiterLock: Promise<void> = Promise.resolve();

  const awaitRateSlot = async (rpmLimit: number): Promise<void> => {
    const previousLock = rateLimiterLock;
    let releaseLock: (() => void) | undefined;
    rateLimiterLock = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });

    await previousLock;
    try {
      const intervalMs = Math.ceil(60000 / Math.max(1, rpmLimit));
      const nowMs = Date.now();
      if (nowMs < nextAllowedRunAt) {
        await sleep(nextAllowedRunAt - nowMs);
      }
      nextAllowedRunAt = Date.now() + intervalMs;
    } finally {
      if (releaseLock) {
        releaseLock();
      }
    }
  };

  const runSlot = async (slot: number): Promise<void> => {
    while (true) {
      try {
        reconcileTerminalRecognitionJobs(database);
        const claimedJob = claimDueRecognitionJob(database);
        if (!claimedJob) {
          await sleep(POLL_IDLE_MS);
          continue;
        }

        console.log(
          `[worker-${slot}] claimed job id=${claimedJob.id} certificateId=${claimedJob.certificateId} attemptNo=${claimedJob.attemptNo} status=${claimedJob.status}`
        );

        const settings = getRuntimeLlmSettings(database);
        await awaitRateSlot(settings.rpmLimit);

        if (!claimedJob.processedPath) {
          const message = "Certificate processed image path is missing";
          markRecognitionAttemptFailed(claimedJob.certificateId, claimedJob.attemptId, message, null);
          markRecognitionJobFailed(database, {
            jobId: claimedJob.id,
            errorMessage: message,
            httpStatus: null
          });
          continue;
        }

        const attemptStartedAt = Date.now();
        const timeoutMs =
          claimedJob.executionAttempts <= 1
            ? OPENAI_COMPATIBLE_REQUEST_TIMEOUT_MS
            : OPENAI_COMPATIBLE_RETRY_TIMEOUT_MS;
        console.log(
          `[worker-${slot}] executing certificateId=${claimedJob.certificateId} attemptNo=${claimedJob.attemptNo} timeoutMs=${timeoutMs}`
        );
        const result = await executeRecognitionAttempt({
          certificateId: claimedJob.certificateId,
          attemptId: claimedJob.attemptId,
          processedPath: claimedJob.processedPath,
          timeoutMs,
          llmSettings: {
            baseUrl: claimedJob.baseUrl,
            apiKey: claimedJob.apiKey,
            model: claimedJob.model
          }
        });

        if (result.outcome === "succeeded") {
          console.log(
            `[worker-${slot}] succeeded certificateId=${claimedJob.certificateId} attemptNo=${claimedJob.attemptNo} durationMs=${Date.now() - attemptStartedAt}`
          );
          markRecognitionJobSucceeded(database, claimedJob.id);
          continue;
        }

        if (result.outcome === "failed") {
          console.error(
            `[worker-${slot}] failed certificateId=${claimedJob.certificateId} attemptNo=${claimedJob.attemptNo} durationMs=${Date.now() - attemptStartedAt} message=${result.errorMessage}`
          );
          markRecognitionJobFailed(database, {
            jobId: claimedJob.id,
            errorMessage: result.errorMessage,
            httpStatus: result.httpStatus
          });
          continue;
        }

        if (claimedJob.executionAttempts >= claimedJob.maxAttempts) {
          const exhaustedMessage = `Retry budget exhausted after ${claimedJob.executionAttempts} attempts: ${result.errorMessage}`;
          console.error(
            `[worker-${slot}] exhausted certificateId=${claimedJob.certificateId} attemptNo=${claimedJob.attemptNo} durationMs=${Date.now() - attemptStartedAt} message=${exhaustedMessage}`
          );
          markRecognitionAttemptFailed(
            claimedJob.certificateId,
            claimedJob.attemptId,
            exhaustedMessage,
            null
          );
          markRecognitionJobFailed(database, {
            jobId: claimedJob.id,
            errorMessage: exhaustedMessage,
            httpStatus: result.httpStatus
          });
          continue;
        }

        const delaySeconds =
          result.retryAfterSeconds !== null
            ? result.retryAfterSeconds
            : resolveBackoffSeconds(claimedJob.executionAttempts);
        console.warn(
          `[worker-${slot}] retry scheduled certificateId=${claimedJob.certificateId} attemptNo=${claimedJob.attemptNo} durationMs=${Date.now() - attemptStartedAt} delaySeconds=${delaySeconds} message=${result.errorMessage}`
        );
        scheduleRecognitionJobRetry(database, {
          jobId: claimedJob.id,
          nextRunAt: toIsoAfterSeconds(delaySeconds),
          errorMessage: result.errorMessage,
          httpStatus: result.httpStatus
        });
      } catch (error) {
        if (isSqliteBusyError(error)) {
          console.warn(
            `[worker-${slot}] sqlite busy/locked, retrying in ${SQLITE_BUSY_RETRY_MS}ms: ${
              error instanceof Error ? error.message : "unknown"
            }`
          );
          await sleep(SQLITE_BUSY_RETRY_MS);
          continue;
        }

        console.error(
          `[worker-${slot}] loop error: ${error instanceof Error ? error.stack ?? error.message : String(error)}`
        );
        await sleep(WORKER_RECOVERY_RETRY_MS);
      }
    }
  };

  const runners = Array.from({ length: workerConcurrency }, (_, index) => runSlot(index + 1));
  await Promise.all(runners);
};

export const startRecognitionWorkerLoop = (): void => {
  if (workerStarted) {
    return;
  }

  workerStarted = true;
  console.log("[worker] embedded runner starting");
  void runWorkerLoop();
};
