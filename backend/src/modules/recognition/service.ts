import path from "node:path";
import { LlmSettings } from "../../config.js";
import { getDatabase } from "../../db/connection.js";
import { STORAGE_ROOT } from "../../db/paths.js";
import { PREPROCESS_VERSION } from "../preprocess/image-preprocess.js";
import {
  createRecognitionAttempt,
  finalizeRecognitionAttempt,
  getCertificateRecognitionTarget,
  setCertificateRecognitionResult,
  transitionCertificateStatus
} from "../certificates/repository.js";
import { getRuntimeLlmSettings } from "../settings/repository.js";
import {
  createRecognitionJob,
  getActiveRecognitionJobByCertificateId,
  getRecognitionJobByIdempotencyKey,
  RECOGNITION_MAX_ATTEMPTS
} from "./queue-repository.js";
import {
  OpenAiCompatibleHttpError,
  recognizeWithOpenAiCompatible,
  RECOGNITION_PROMPT_VERSION
} from "./llm-adapter.js";
import {
  parseRecognitionContent,
  parseRecognitionContentLenient,
  RecognitionParseError
} from "./parsing.js";
import { exactMatchStudent } from "./student-mapping.js";

export class RecognizeJobValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "RecognizeJobValidationError";
    this.code = code;
  }
}

const toStorageAbsolutePath = (relativePath: string): string => {
  return path.join(STORAGE_ROOT, ...relativePath.split("/"));
};

export type QueuedRecognitionJob = {
  jobId: string;
  certificateId: string;
  status: "queued";
  attemptNo: number;
  idempotencyKey: string;
  duplicate: boolean;
};

type ExecuteRecognitionAttemptInput = {
  certificateId: string;
  attemptId: string;
  processedPath: string;
  llmSettings: LlmSettings;
  promptAppendix?: string;
  timeoutMs?: number;
};

type ExecuteRecognitionAttemptResult =
  | { outcome: "succeeded" }
  | { outcome: "failed"; errorMessage: string; httpStatus: number | null }
  | {
      outcome: "retryable_error";
      errorMessage: string;
      httpStatus: number | null;
      retryAfterSeconds: number | null;
    };

const isRetryableHttpStatus = (status: number): boolean => {
  return status === 429 || status >= 500;
};

const isRetryableNetworkError = (error: unknown): boolean => {
  if (!(error instanceof Error)) {
    return false;
  }

  if (error.name === "AbortError") {
    return true;
  }

  return error instanceof TypeError;
};

const parseAttemptNoFromKey = (idempotencyKey: string, certificateId: string): number | null => {
  const escapedCertificateId = certificateId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`^recognize:${escapedCertificateId}:(\\d+)$`);
  const match = idempotencyKey.match(regex);
  if (!match) {
    return null;
  }

  const attemptNo = Number(match[1]);
  if (!Number.isInteger(attemptNo) || attemptNo <= 0) {
    return null;
  }

  return attemptNo;
};

type PromptReferenceKey =
  | "recognizedName"
  | "awardName"
  | "awardDateText"
  | "awardDatePrecision"
  | "awardingOrg"
  | "regionLevel"
  | "awardLevel"
  | "awardCategory"
  | "recordContent";

type PromptReferenceValues = Record<PromptReferenceKey, string>;

const normalizePromptValue = (value: string | null | undefined): string => {
  return typeof value === "string" ? value.trim() : "";
};

const toPromptReferenceValues = (payload: Record<string, unknown>): PromptReferenceValues => {
  return {
    recognizedName: normalizePromptValue(typeof payload.recognizedName === "string" ? payload.recognizedName : ""),
    awardName: normalizePromptValue(typeof payload.awardName === "string" ? payload.awardName : ""),
    awardDateText: normalizePromptValue(typeof payload.awardDateText === "string" ? payload.awardDateText : ""),
    awardDatePrecision: normalizePromptValue(
      typeof payload.awardDatePrecision === "string" ? payload.awardDatePrecision : ""
    ),
    awardingOrg: normalizePromptValue(typeof payload.awardingOrg === "string" ? payload.awardingOrg : ""),
    regionLevel: normalizePromptValue(typeof payload.regionLevel === "string" ? payload.regionLevel : ""),
    awardLevel: normalizePromptValue(typeof payload.awardLevel === "string" ? payload.awardLevel : ""),
    awardCategory: normalizePromptValue(typeof payload.awardCategory === "string" ? payload.awardCategory : ""),
    recordContent: normalizePromptValue(typeof payload.recordContent === "string" ? payload.recordContent : "")
  };
};

const buildPromptAppendix = (
  current: PromptReferenceValues,
  previous: PromptReferenceValues | null
): string | null => {
  const strongReferences: Partial<PromptReferenceValues> = {};
  const keys = Object.keys(current) as PromptReferenceKey[];

  for (const key of keys) {
    const currentValue = normalizePromptValue(current[key]);
    if (!currentValue) {
      continue;
    }

    const previousValue = normalizePromptValue(previous?.[key] ?? "");
    if (!previous || previousValue !== currentValue) {
      strongReferences[key] = currentValue;
    }
  }

  if (Object.keys(strongReferences).length === 0 && !previous) {
    return null;
  }

  const appendixSections: string[] = [
    "【人工复核上下文（追加提示，位于主提示词尾部）】",
    "你会看到两类参考信息：强参考（优先遵循）与弱参考（仅参考，可被图片证据推翻）。",
    "请先遵循图片证据，再综合参考信息进行结构化输出。"
  ];

  if (Object.keys(strongReferences).length > 0) {
    appendixSections.push("【强参考（必须优先遵循）】");
    appendixSections.push(JSON.stringify(strongReferences, null, 2));
    appendixSections.push("- 强参考字段与图片不冲突时，必须保持一致。\n- 若 strong.recognizedName 存在，recordContent 中人物姓名必须与其一致。\n- 若 strong.awardName 存在，recordContent 中奖项名称应与其语义一致。\n- 若 strong.awardDateText 存在，recordContent 中时间表达应与其一致。\n- 不得输出与强参考冲突的值。\n");
  }

  if (previous) {
    appendixSections.push("【弱参考（仅供参考）】");
    appendixSections.push(JSON.stringify(previous, null, 2));
    appendixSections.push("- 弱参考是上一版识别结果，可用于补全语义，但不能凌驾于图片证据与强参考之上。\n");
  }

  return appendixSections.join("\n");
};

const buildRecognitionPromptAppendix = (
  certificateId: string,
  currentAttemptId: string
): string | null => {
  const database = getDatabase();
  const currentRow = database
    .prepare(
      `
      SELECT recognized_name,
             award_name,
             award_date_text,
             award_date_precision,
             awarding_org,
             region_level,
             award_level,
             award_category,
             record_content,
             student_name
      FROM certificates
      WHERE id = ?
      LIMIT 1
      `
    )
    .get(certificateId) as
    | {
        recognized_name: string | null;
        award_name: string | null;
        award_date_text: string | null;
        award_date_precision: string | null;
        awarding_org: string | null;
        region_level: string | null;
        award_level: string | null;
        award_category: string | null;
        record_content: string | null;
        student_name: string | null;
      }
    | undefined;

  if (!currentRow) {
    return null;
  }

  const currentValues: PromptReferenceValues = {
    recognizedName: normalizePromptValue(currentRow.student_name ?? currentRow.recognized_name),
    awardName: normalizePromptValue(currentRow.award_name),
    awardDateText: normalizePromptValue(currentRow.award_date_text),
    awardDatePrecision: normalizePromptValue(currentRow.award_date_precision),
    awardingOrg: normalizePromptValue(currentRow.awarding_org),
    regionLevel: normalizePromptValue(currentRow.region_level),
    awardLevel: normalizePromptValue(currentRow.award_level),
    awardCategory: normalizePromptValue(currentRow.award_category),
    recordContent: normalizePromptValue(currentRow.record_content)
  };

  const previousAttempt = database
    .prepare(
      `
      SELECT parsed_result
      FROM recognition_attempts
      WHERE certificate_id = ?
        AND id != ?
        AND parsed_result IS NOT NULL
      ORDER BY attempt_no DESC
      LIMIT 1
      `
    )
    .get(certificateId, currentAttemptId) as { parsed_result: string | null } | undefined;

  let previousValues: PromptReferenceValues | null = null;
  if (previousAttempt?.parsed_result) {
    try {
      const parsed = JSON.parse(previousAttempt.parsed_result) as Record<string, unknown>;
      previousValues = toPromptReferenceValues(parsed);
    } catch {
      previousValues = null;
    }
  }

  return buildPromptAppendix(currentValues, previousValues);
};

export const enqueueRecognitionJob = (
  certificateId: string,
  requestedIdempotencyKey?: string
): QueuedRecognitionJob => {
  const database = getDatabase();
  const target = getCertificateRecognitionTarget(database, certificateId);
  if (!target) {
    throw new RecognizeJobValidationError(
      "CERTIFICATE_NOT_FOUND",
      `Certificate not found: ${certificateId}`
    );
  }

  if (target.status !== "queued" && target.status !== "uploaded") {
    throw new RecognizeJobValidationError(
      "INVALID_CERTIFICATE_STATUS",
      `Certificate status must be uploaded or queued, received: ${target.status}`
    );
  }

  if (!target.processedPath) {
    throw new RecognizeJobValidationError(
      "MISSING_PROCESSED_IMAGE",
      "Certificate processed image path is required before recognition"
    );
  }

  if (requestedIdempotencyKey) {
    const existingByKey = getRecognitionJobByIdempotencyKey(database, requestedIdempotencyKey);
    if (existingByKey) {
      return {
        jobId: existingByKey.id,
        certificateId: existingByKey.certificateId,
        status: "queued",
        attemptNo: existingByKey.attemptNo,
        idempotencyKey: existingByKey.idempotencyKey,
        duplicate: true
      };
    }
  }

  const existingActive = getActiveRecognitionJobByCertificateId(database, certificateId);
  if (existingActive) {
    return {
      jobId: existingActive.id,
      certificateId: existingActive.certificateId,
      status: "queued",
      attemptNo: existingActive.attemptNo,
      idempotencyKey: existingActive.idempotencyKey,
      duplicate: true
    };
  }

  if (target.status === "uploaded") {
    transitionCertificateStatus(database, certificateId, "preprocessing");
    transitionCertificateStatus(database, certificateId, "queued");
  }

  const llmSettings = getRuntimeLlmSettings(database);
  const nextAttemptNo = Number(
    (
      database
        .prepare(
          "SELECT COALESCE(MAX(attempt_no), 0) + 1 AS next_attempt_no FROM recognition_attempts WHERE certificate_id = ?"
        )
        .get(certificateId) as { next_attempt_no: number }
    ).next_attempt_no
  );
  const computedIdempotencyKey = `recognize:${certificateId}:${nextAttemptNo}`;
  const idempotencyKey = requestedIdempotencyKey ?? computedIdempotencyKey;
  if (idempotencyKey !== computedIdempotencyKey) {
    throw new RecognizeJobValidationError(
      "INVALID_IDEMPOTENCY_KEY",
      `idempotencyKey must match ${computedIdempotencyKey}`
    );
  }

  const attemptNoFromKey = parseAttemptNoFromKey(idempotencyKey, certificateId);
  if (attemptNoFromKey === null || attemptNoFromKey !== nextAttemptNo) {
    throw new RecognizeJobValidationError(
      "INVALID_IDEMPOTENCY_KEY",
      "idempotencyKey must match format recognize:{certificateId}:{attemptNo}"
    );
  }

  const attempt = createRecognitionAttempt(database, {
    certificateId,
    baseUrl: llmSettings.baseUrl,
    apiKeySnapshot: llmSettings.apiKey,
    model: llmSettings.model,
    promptVersion: RECOGNITION_PROMPT_VERSION,
    preprocessVersion: PREPROCESS_VERSION
  });

  if (attempt.attemptNo !== nextAttemptNo) {
    throw new Error(
      `Unexpected attempt number mismatch for certificate ${certificateId}: expected ${nextAttemptNo}, got ${attempt.attemptNo}`
    );
  }

  createRecognitionJob(database, {
    id: attempt.id,
    certificateId,
    attemptId: attempt.id,
    attemptNo: attempt.attemptNo,
    idempotencyKey,
    maxAttempts: RECOGNITION_MAX_ATTEMPTS
  });

  return {
    jobId: attempt.id,
    certificateId,
    status: "queued",
    attemptNo: attempt.attemptNo,
    idempotencyKey,
    duplicate: false
  };
};

export const markRecognitionAttemptFailed = (
  certificateId: string,
  attemptId: string,
  errorMessage: string,
  rawResponse: string | null
): void => {
  const database = getDatabase();
  finalizeRecognitionAttempt(database, attemptId, {
    rawResponse,
    parsedResult: null,
    errorMessage
  });

  const currentStatus = getCertificateRecognitionTarget(database, certificateId)?.status;
  if (currentStatus === "recognizing") {
    transitionCertificateStatus(database, certificateId, "failed");
  }
};

export const executeRecognitionAttempt = async (
  input: ExecuteRecognitionAttemptInput
): Promise<ExecuteRecognitionAttemptResult> => {
  const database = getDatabase();
  const processedImageAbsolutePath = toStorageAbsolutePath(input.processedPath);
  const currentStatus = getCertificateRecognitionTarget(database, input.certificateId)?.status;

  if (currentStatus === "queued") {
    transitionCertificateStatus(database, input.certificateId, "recognizing");
  }

  if (currentStatus !== "queued" && currentStatus !== "recognizing") {
    return {
      outcome: "failed",
      errorMessage: `Certificate is not ready for recognition. Current status: ${currentStatus ?? "unknown"}`,
      httpStatus: null
    };
  }

  try {
    const promptAppendix: string | undefined =
      input.promptAppendix ??
      buildRecognitionPromptAppendix(input.certificateId, input.attemptId) ??
      undefined;
    const llmResult = await recognizeWithOpenAiCompatible(
      input.llmSettings,
      processedImageAbsolutePath,
      promptAppendix,
      input.timeoutMs
    );
    try {
      const parsedRecognition = parseRecognitionContent(llmResult.content);
      const mapping = await exactMatchStudent(parsedRecognition.recognizedName);

      setCertificateRecognitionResult(
        database,
        input.certificateId,
        input.attemptId,
        parsedRecognition,
        mapping.mappingStatus,
        mapping.studentSnapshot
      );

      finalizeRecognitionAttempt(database, input.attemptId, {
        rawResponse: llmResult.rawResponse,
        parsedResult: JSON.stringify(parsedRecognition),
        errorMessage: null
      });

      transitionCertificateStatus(database, input.certificateId, "needs_review");
      return { outcome: "succeeded" };
    } catch (error) {
      if (error instanceof RecognitionParseError) {
        if (/exceeds max length/i.test(error.message)) {
          const parsedRecognition = parseRecognitionContentLenient(llmResult.content);
          const mapping = await exactMatchStudent(parsedRecognition.recognizedName);

          setCertificateRecognitionResult(
            database,
            input.certificateId,
            input.attemptId,
            parsedRecognition,
            mapping.mappingStatus,
            mapping.studentSnapshot
          );

          const manualFixMessage = `${error.message}. Parsed result has been saved; please manually correct overlength fields.`;
          finalizeRecognitionAttempt(database, input.attemptId, {
            rawResponse: llmResult.rawResponse,
            parsedResult: JSON.stringify(parsedRecognition),
            errorMessage: manualFixMessage
          });

          const latestStatus = getCertificateRecognitionTarget(database, input.certificateId)?.status;
          if (latestStatus === "recognizing") {
            transitionCertificateStatus(database, input.certificateId, "failed");
          }

          return {
            outcome: "failed",
            errorMessage: manualFixMessage,
            httpStatus: null
          };
        }

        finalizeRecognitionAttempt(database, input.attemptId, {
          rawResponse: llmResult.rawResponse,
          parsedResult: null,
          errorMessage: error.message
        });

        const latestStatus = getCertificateRecognitionTarget(database, input.certificateId)?.status;
        if (latestStatus === "recognizing") {
          transitionCertificateStatus(database, input.certificateId, "failed");
        }

        return {
          outcome: "failed",
          errorMessage: error.message,
          httpStatus: null
        };
      }

      throw error;
    }
  } catch (error) {
    if (error instanceof OpenAiCompatibleHttpError) {
      if (isRetryableHttpStatus(error.status)) {
        return {
          outcome: "retryable_error",
          errorMessage: `HTTP_${error.status}: ${error.responseText}`,
          httpStatus: error.status,
          retryAfterSeconds: error.retryAfterSeconds
        };
      }

      const errorMessage = `HTTP_${error.status}: ${error.responseText}`;
      markRecognitionAttemptFailed(input.certificateId, input.attemptId, errorMessage, error.responseText);
      return {
        outcome: "failed",
        errorMessage,
        httpStatus: error.status
      };
    }

    if (isRetryableNetworkError(error)) {
      const message = error instanceof Error ? error.message : "Network request failed";
      return {
        outcome: "retryable_error",
        errorMessage: `NETWORK_ERROR: ${message}`,
        httpStatus: null,
        retryAfterSeconds: null
      };
    }

    const errorMessage = error instanceof Error ? error.message : "Recognition failed";
    markRecognitionAttemptFailed(input.certificateId, input.attemptId, errorMessage, null);
    return {
      outcome: "failed",
      errorMessage,
      httpStatus: null
    };
  }
};
