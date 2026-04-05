import { DatabaseSync } from "node:sqlite";
import { CertificateStatus } from "../certificates/status-machine.js";

export const RECOGNITION_RETRY_BACKOFF_SECONDS = [600, 1200, 1200, 1200, 1200] as const;
export const RECOGNITION_MAX_ATTEMPTS = 5;

export type RecognitionJobStatus =
  | "queued"
  | "running"
  | "retry_scheduled"
  | "succeeded"
  | "failed";

export type RecognitionQueueJob = {
  id: string;
  certificateId: string;
  attemptId: string;
  attemptNo: number;
  idempotencyKey: string;
  status: RecognitionJobStatus;
  executionAttempts: number;
  maxAttempts: number;
  nextRunAt: string;
  lastError: string | null;
  lastHttpStatus: number | null;
};

export type ClaimedRecognitionQueueJob = RecognitionQueueJob & {
  certificateStatus: CertificateStatus;
  processedPath: string | null;
  baseUrl: string;
  apiKey: string;
  model: string;
};

const ACTIVE_STATUSES: RecognitionJobStatus[] = ["queued", "running", "retry_scheduled"];

const mapJobRow = (row: {
  id: string;
  certificate_id: string;
  attempt_id: string;
  attempt_no: number;
  idempotency_key: string;
  status: RecognitionJobStatus;
  execution_attempts: number;
  max_attempts: number;
  next_run_at: string;
  last_error: string | null;
  last_http_status: number | null;
}): RecognitionQueueJob => {
  return {
    id: row.id,
    certificateId: row.certificate_id,
    attemptId: row.attempt_id,
    attemptNo: row.attempt_no,
    idempotencyKey: row.idempotency_key,
    status: row.status,
    executionAttempts: row.execution_attempts,
    maxAttempts: row.max_attempts,
    nextRunAt: row.next_run_at,
    lastError: row.last_error,
    lastHttpStatus: row.last_http_status
  };
};

export const getActiveRecognitionJobByCertificateId = (
  database: DatabaseSync,
  certificateId: string
): RecognitionQueueJob | null => {
  const row = database
    .prepare(
      `
      SELECT id,
             certificate_id,
             attempt_id,
             attempt_no,
             idempotency_key,
             status,
             execution_attempts,
             max_attempts,
             next_run_at,
             last_error,
             last_http_status
      FROM recognition_jobs
      WHERE certificate_id = ?
        AND status IN (?, ?, ?)
      ORDER BY created_at DESC
      LIMIT 1
      `
    )
    .get(certificateId, ...ACTIVE_STATUSES) as
    | {
        id: string;
        certificate_id: string;
        attempt_id: string;
        attempt_no: number;
        idempotency_key: string;
        status: RecognitionJobStatus;
        execution_attempts: number;
        max_attempts: number;
        next_run_at: string;
        last_error: string | null;
        last_http_status: number | null;
      }
    | undefined;

  return row ? mapJobRow(row) : null;
};

export const getRecognitionJobByIdempotencyKey = (
  database: DatabaseSync,
  idempotencyKey: string
): RecognitionQueueJob | null => {
  const row = database
    .prepare(
      `
      SELECT id,
             certificate_id,
             attempt_id,
             attempt_no,
             idempotency_key,
             status,
             execution_attempts,
             max_attempts,
             next_run_at,
             last_error,
             last_http_status
      FROM recognition_jobs
      WHERE idempotency_key = ?
      LIMIT 1
      `
    )
    .get(idempotencyKey) as
    | {
        id: string;
        certificate_id: string;
        attempt_id: string;
        attempt_no: number;
        idempotency_key: string;
        status: RecognitionJobStatus;
        execution_attempts: number;
        max_attempts: number;
        next_run_at: string;
        last_error: string | null;
        last_http_status: number | null;
      }
    | undefined;

  return row ? mapJobRow(row) : null;
};

export const createRecognitionJob = (
  database: DatabaseSync,
  input: {
    id: string;
    certificateId: string;
    attemptId: string;
    attemptNo: number;
    idempotencyKey: string;
    maxAttempts?: number;
  }
): RecognitionQueueJob => {
  const now = new Date().toISOString();
  const maxAttempts = input.maxAttempts ?? RECOGNITION_MAX_ATTEMPTS;

  database
    .prepare(
      `
      INSERT INTO recognition_jobs(
        id,
        certificate_id,
        attempt_id,
        attempt_no,
        idempotency_key,
        status,
        execution_attempts,
        max_attempts,
        next_run_at,
        created_at,
        updated_at
      ) VALUES(?, ?, ?, ?, ?, 'queued', 0, ?, ?, ?, ?)
      `
    )
    .run(
      input.id,
      input.certificateId,
      input.attemptId,
      input.attemptNo,
      input.idempotencyKey,
      maxAttempts,
      now,
      now,
      now
    );

  return {
    id: input.id,
    certificateId: input.certificateId,
    attemptId: input.attemptId,
    attemptNo: input.attemptNo,
    idempotencyKey: input.idempotencyKey,
    status: "queued",
    executionAttempts: 0,
    maxAttempts,
    nextRunAt: now,
    lastError: null,
    lastHttpStatus: null
  };
};

export const recoverRecognitionJobsAfterRestart = (
  database: DatabaseSync
): { recoveredRunning: number; reconciledTerminal: number } => {
  const now = new Date().toISOString();
  const recovered = database
    .prepare(
      `
      UPDATE recognition_jobs
      SET status = 'retry_scheduled',
          next_run_at = ?,
          updated_at = ?,
          last_error = COALESCE(last_error, 'worker_restart_recovery')
      WHERE status = 'running'
      `
    )
    .run(now, now);

  const reconciled = reconcileTerminalRecognitionJobs(database);
  return {
    recoveredRunning: Number(recovered.changes),
    reconciledTerminal: reconciled
  };
};

export const reconcileTerminalRecognitionJobs = (database: DatabaseSync): number => {
  const now = new Date().toISOString();
  const result = database
    .prepare(
      `
      UPDATE recognition_jobs
      SET status = CASE
            WHEN certificates.status = 'needs_review' THEN 'succeeded'
            WHEN certificates.status = 'failed' THEN 'failed'
            ELSE recognition_jobs.status
          END,
          finished_at = CASE
            WHEN certificates.status IN ('needs_review', 'failed') THEN COALESCE(finished_at, ?)
            ELSE finished_at
          END,
          updated_at = CASE
            WHEN certificates.status IN ('needs_review', 'failed') THEN ?
            ELSE recognition_jobs.updated_at
          END
      FROM certificates
      WHERE recognition_jobs.certificate_id = certificates.id
        AND recognition_jobs.status IN ('queued', 'running', 'retry_scheduled')
        AND certificates.status IN ('needs_review', 'failed')
      `
    )
    .run(now, now);

  return Number(result.changes);
};

export const claimDueRecognitionJob = (
  database: DatabaseSync,
  nowIso = new Date().toISOString()
): ClaimedRecognitionQueueJob | null => {
  database.exec("BEGIN IMMEDIATE");
  try {
    const row = database
      .prepare(
        `
        SELECT jobs.id,
               jobs.certificate_id,
               jobs.attempt_id,
               jobs.attempt_no,
               jobs.idempotency_key,
               jobs.status,
               jobs.execution_attempts,
               jobs.max_attempts,
               jobs.next_run_at,
               jobs.last_error,
               jobs.last_http_status,
               certificates.status AS certificate_status,
               certificates.processed_path,
               attempts.base_url,
               attempts.api_key_snapshot,
               attempts.model
         FROM recognition_jobs AS jobs
         INNER JOIN certificates ON certificates.id = jobs.certificate_id
         INNER JOIN recognition_attempts AS attempts ON attempts.id = jobs.attempt_id
         WHERE jobs.status IN ('queued', 'retry_scheduled')
           AND jobs.next_run_at <= ?
        ORDER BY jobs.next_run_at ASC, jobs.created_at ASC
        LIMIT 1
        `
      )
      .get(nowIso) as
      | {
          id: string;
          certificate_id: string;
          attempt_id: string;
          attempt_no: number;
          idempotency_key: string;
          status: RecognitionJobStatus;
          execution_attempts: number;
          max_attempts: number;
          next_run_at: string;
          last_error: string | null;
          last_http_status: number | null;
          certificate_status: CertificateStatus;
          processed_path: string | null;
          base_url: string;
          api_key: string;
          api_key_snapshot: string | null;
          model: string;
        }
      | undefined;

    if (!row) {
      database.exec("COMMIT");
      return null;
    }

    const updated = database
      .prepare(
        `
        UPDATE recognition_jobs
        SET status = 'running',
            execution_attempts = execution_attempts + 1,
            started_at = ?,
            updated_at = ?
        WHERE id = ?
          AND status IN ('queued', 'retry_scheduled')
        `
      )
      .run(nowIso, nowIso, row.id);

    if (updated.changes !== 1) {
      database.exec("COMMIT");
      return null;
    }

    database.exec("COMMIT");
    return {
      id: row.id,
      certificateId: row.certificate_id,
      attemptId: row.attempt_id,
      attemptNo: row.attempt_no,
      idempotencyKey: row.idempotency_key,
      status: "running",
      executionAttempts: row.execution_attempts + 1,
      maxAttempts: row.max_attempts,
      nextRunAt: row.next_run_at,
      lastError: row.last_error,
      lastHttpStatus: row.last_http_status,
      certificateStatus: row.certificate_status,
      processedPath: row.processed_path,
      baseUrl: row.base_url,
      apiKey: row.api_key_snapshot ?? "",
      model: row.model
    };
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

export const markRecognitionJobSucceeded = (database: DatabaseSync, jobId: string): void => {
  const now = new Date().toISOString();
  database
    .prepare(
      `
      UPDATE recognition_jobs
      SET status = 'succeeded',
          finished_at = ?,
          updated_at = ?
      WHERE id = ?
      `
    )
    .run(now, now, jobId);
};

export const scheduleRecognitionJobRetry = (
  database: DatabaseSync,
  input: {
    jobId: string;
    nextRunAt: string;
    errorMessage: string;
    httpStatus: number | null;
  }
): void => {
  const now = new Date().toISOString();
  database
    .prepare(
      `
      UPDATE recognition_jobs
      SET status = 'retry_scheduled',
          next_run_at = ?,
          last_error = ?,
          last_http_status = ?,
          updated_at = ?
      WHERE id = ?
      `
    )
    .run(input.nextRunAt, input.errorMessage, input.httpStatus, now, input.jobId);
};

export const markRecognitionJobFailed = (
  database: DatabaseSync,
  input: {
    jobId: string;
    errorMessage: string;
    httpStatus: number | null;
  }
): void => {
  const now = new Date().toISOString();
  database
    .prepare(
      `
      UPDATE recognition_jobs
      SET status = 'failed',
          last_error = ?,
          last_http_status = ?,
          finished_at = ?,
          updated_at = ?
      WHERE id = ?
      `
    )
    .run(input.errorMessage, input.httpStatus, now, now, input.jobId);
};
