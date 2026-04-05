import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  CertificateStatus,
  assertValidStatusTransition
} from "./status-machine.js";

type CreateCertificateInput = {
  originalPath: string;
  fileHash: string;
  originalFilename?: string;
  originalFileSizeBytes?: number;
  processedFileSizeBytes?: number;
  processedPath?: string;
  status?: CertificateStatus;
  awardDateText?: string;
  awardDatePrecision?: "month" | "day";
};

export type MappingStatus = "matched" | "unmatched" | "ambiguous";
export type AwardCategory = "身心健康" | "思想品德" | "学业成就" | "艺术素养";

export type RecognitionFields = {
  recognizedName: string;
  awardName: string;
  awardDateText: string;
  awardDatePrecision: "month" | "day";
  awardingOrg: string;
  regionLevel: string;
  awardLevel: string;
  awardCategory: AwardCategory;
  recordContent: string;
};

export type StudentSnapshot = {
  name: string;
  user: string;
  className: string;
};

type CertificateRow = {
  id: string;
  status: CertificateStatus;
};

export const createCertificate = (
  database: DatabaseSync,
  input: CreateCertificateInput
): CertificateRow => {
  const now = new Date().toISOString();
  const id = randomUUID();
  const status = input.status ?? "uploaded";

  database
    .prepare(
      `
      INSERT INTO certificates(
        id,
        original_path,
        processed_path,
        file_hash,
        original_filename,
        original_file_size_bytes,
        processed_file_size_bytes,
        award_date_text,
        award_date_precision,
        status,
        is_deleted,
        created_at,
        updated_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `
    )
    .run(
      id,
      input.originalPath,
      input.processedPath ?? null,
      input.fileHash,
      input.originalFilename ?? null,
      input.originalFileSizeBytes ?? null,
      input.processedFileSizeBytes ?? null,
      input.awardDateText ?? null,
      input.awardDatePrecision ?? null,
      status,
      now,
      now
    );

  return { id, status };
};

export const setCertificateProcessedPath = (
  database: DatabaseSync,
  certificateId: string,
  processedPath: string
): void => {
  database
    .prepare(
      `
      UPDATE certificates
      SET processed_path = ?,
          updated_at = ?
      WHERE id = ?
      `
    )
    .run(processedPath, new Date().toISOString(), certificateId);
};

export const setCertificateOriginalPath = (
  database: DatabaseSync,
  certificateId: string,
  originalPath: string
): void => {
  database
    .prepare(
      `
      UPDATE certificates
      SET original_path = ?,
          updated_at = ?
      WHERE id = ?
      `
    )
    .run(originalPath, new Date().toISOString(), certificateId);
};

export const setCertificateFileSizeMetrics = (
  database: DatabaseSync,
  certificateId: string,
  input: {
    originalFileSizeBytes?: number;
    processedFileSizeBytes?: number;
  }
): void => {
  database
    .prepare(
      `
      UPDATE certificates
      SET original_file_size_bytes = COALESCE(?, original_file_size_bytes),
          processed_file_size_bytes = COALESCE(?, processed_file_size_bytes),
          updated_at = ?
      WHERE id = ?
      `
    )
    .run(
      input.originalFileSizeBytes ?? null,
      input.processedFileSizeBytes ?? null,
      new Date().toISOString(),
      certificateId
    );
};

export type UploadListItem = {
  certificateId: string;
  status: CertificateStatus;
  jobStatus: "queued" | "running" | "retry_scheduled" | null;
  executionAttempts: number;
  maxAttempts: number;
  nextRunAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  activeElapsedMs: number | null;
  latestElapsedMs: number | null;
  lastError: string | null;
  lastHttpStatus: number | null;
  originalFileSizeBytes: number | null;
  processedFileSizeBytes: number | null;
  originalFilename: string | null;
  originalPath: string;
  processedPath: string | null;
  thumbnailPath: string | null;
  mappingStatus: MappingStatus | null;
  studentName: string | null;
  studentUser: string | null;
  studentClass: string | null;
  recognizedName: string | null;
  awardName: string | null;
  awardDateText: string | null;
  regionLevel: string | null;
  awardLevel: string | null;
  awardCategory: AwardCategory | null;
  awardingOrg: string | null;
  uploadedAt: string;
};

export const listUploads = (
  database: DatabaseSync,
  limit = 100
): UploadListItem[] => {
  const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 100;
  const rows = database
    .prepare(
      `
      SELECT c.id,
             c.status,
             c.original_filename,
             c.original_file_size_bytes,
             c.processed_file_size_bytes,
             c.original_path,
             c.processed_path,
             c.mapping_status,
             c.student_name,
             c.student_user,
             c.student_class,
             c.recognized_name,
             c.award_name,
              c.award_date_text,
              c.region_level,
              c.award_level,
              c.award_category,
              c.awarding_org,
              c.created_at,
              (
                SELECT rj.started_at
                FROM recognition_jobs rj
                WHERE rj.certificate_id = c.id
                ORDER BY rj.created_at DESC
                LIMIT 1
              ) AS latest_started_at,
              (
                SELECT rj.finished_at
                FROM recognition_jobs rj
                WHERE rj.certificate_id = c.id
                ORDER BY rj.created_at DESC
                LIMIT 1
              ) AS latest_finished_at,
              (
                SELECT rj.status
                FROM recognition_jobs rj
               WHERE rj.certificate_id = c.id
                 AND rj.status IN ('queued', 'running', 'retry_scheduled')
               ORDER BY rj.created_at DESC
               LIMIT 1
             ) AS job_status,
             (
               SELECT rj.execution_attempts
               FROM recognition_jobs rj
               WHERE rj.certificate_id = c.id
                 AND rj.status IN ('queued', 'running', 'retry_scheduled')
               ORDER BY rj.created_at DESC
               LIMIT 1
             ) AS execution_attempts,
             (
               SELECT rj.max_attempts
               FROM recognition_jobs rj
               WHERE rj.certificate_id = c.id
                 AND rj.status IN ('queued', 'running', 'retry_scheduled')
               ORDER BY rj.created_at DESC
               LIMIT 1
             ) AS max_attempts,
             (
               SELECT rj.next_run_at
               FROM recognition_jobs rj
               WHERE rj.certificate_id = c.id
                 AND rj.status IN ('queued', 'running', 'retry_scheduled')
               ORDER BY rj.created_at DESC
               LIMIT 1
             ) AS next_run_at,
             (
               SELECT rj.started_at
               FROM recognition_jobs rj
               WHERE rj.certificate_id = c.id
                 AND rj.status IN ('queued', 'running', 'retry_scheduled')
               ORDER BY rj.created_at DESC
               LIMIT 1
              ) AS started_at,
              (
                SELECT rj.finished_at
                FROM recognition_jobs rj
                WHERE rj.certificate_id = c.id
                  AND rj.status IN ('queued', 'running', 'retry_scheduled')
                ORDER BY rj.created_at DESC
                LIMIT 1
              ) AS finished_at,
              (
                SELECT rj.last_error
                FROM recognition_jobs rj
               WHERE rj.certificate_id = c.id
                 AND rj.status IN ('queued', 'running', 'retry_scheduled')
               ORDER BY rj.created_at DESC
               LIMIT 1
             ) AS last_error,
             (
               SELECT rj.last_http_status
               FROM recognition_jobs rj
               WHERE rj.certificate_id = c.id
                 AND rj.status IN ('queued', 'running', 'retry_scheduled')
               ORDER BY rj.created_at DESC
               LIMIT 1
             ) AS last_http_status
      FROM certificates c
      WHERE c.is_deleted = 0
      ORDER BY c.created_at DESC
      LIMIT ?
      `
    )
    .all(safeLimit) as Array<{
    id: string;
    status: CertificateStatus;
    original_filename: string | null;
    original_file_size_bytes: number | null;
    processed_file_size_bytes: number | null;
    original_path: string;
    processed_path: string | null;
    mapping_status: MappingStatus | null;
    student_name: string | null;
    student_user: string | null;
    student_class: string | null;
    recognized_name: string | null;
    award_name: string | null;
    award_date_text: string | null;
    region_level: string | null;
    award_level: string | null;
    award_category: AwardCategory | null;
    awarding_org: string | null;
    created_at: string;
    latest_started_at: string | null;
    latest_finished_at: string | null;
    job_status: "queued" | "running" | "retry_scheduled" | null;
    execution_attempts: number | null;
    max_attempts: number | null;
    next_run_at: string | null;
    started_at: string | null;
    finished_at: string | null;
    last_error: string | null;
    last_http_status: number | null;
  }>;

  return rows.map((row) => ({
    certificateId: row.id,
    status: row.status,
    jobStatus: row.job_status,
    executionAttempts: row.execution_attempts ?? 0,
    maxAttempts: row.max_attempts ?? 0,
    nextRunAt: row.next_run_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    activeElapsedMs:
      row.started_at && row.finished_at
        ? Math.max(0, Date.parse(row.finished_at) - Date.parse(row.started_at))
        : null,
    latestElapsedMs:
      row.latest_started_at && row.latest_finished_at
        ? Math.max(0, Date.parse(row.latest_finished_at) - Date.parse(row.latest_started_at))
        : null,
    lastError: row.last_error,
    lastHttpStatus: row.last_http_status,
    originalFileSizeBytes: row.original_file_size_bytes,
    processedFileSizeBytes: row.processed_file_size_bytes,
    originalFilename: row.original_filename,
    originalPath: row.original_path,
    processedPath: row.processed_path,
    thumbnailPath: row.processed_path,
    mappingStatus: row.mapping_status,
    studentName: row.student_name,
    studentUser: row.student_user,
    studentClass: row.student_class,
    recognizedName: row.recognized_name,
    awardName: row.award_name,
    awardDateText: row.award_date_text,
    regionLevel: row.region_level,
    awardLevel: row.award_level,
    awardCategory: row.award_category,
    awardingOrg: row.awarding_org,
    uploadedAt: row.created_at
  }));
};

export const getCertificateStatusById = (
  database: DatabaseSync,
  certificateId: string
): CertificateStatus | null => {
  const row = database
    .prepare("SELECT status FROM certificates WHERE id = ?")
    .get(certificateId) as { status: CertificateStatus } | undefined;

  return row?.status ?? null;
};

export const findCertificateByFileHash = (
  database: DatabaseSync,
  fileHash: string
): { id: string; status: CertificateStatus } | null => {
  const row = database
    .prepare(
      `
      SELECT id, status
      FROM certificates
      WHERE file_hash = ?
        AND is_deleted = 0
      ORDER BY created_at DESC
      LIMIT 1
      `
    )
    .get(fileHash) as
    | {
        id: string;
        status: CertificateStatus;
      }
    | undefined;

  return row ? { id: row.id, status: row.status } : null;
};

export const transitionCertificateStatus = (
  database: DatabaseSync,
  certificateId: string,
  toStatus: CertificateStatus
): CertificateRow | null => {
  const fromStatus = getCertificateStatusById(database, certificateId);
  if (!fromStatus) {
    return null;
  }

  assertValidStatusTransition(fromStatus, toStatus);

  const now = new Date().toISOString();
  const isDeleted = toStatus === "deleted" ? 1 : 0;

  database
    .prepare(
      `
      UPDATE certificates
      SET status = ?,
          is_deleted = ?,
          deleted_at = CASE WHEN ? = 'deleted' THEN ? ELSE deleted_at END,
          updated_at = ?
      WHERE id = ?
      `
    )
    .run(toStatus, isDeleted, toStatus, now, now, certificateId);

  return { id: certificateId, status: toStatus };
};

export type CertificateRecognitionTarget = {
  id: string;
  status: CertificateStatus;
  processedPath: string | null;
};

export const getCertificateRecognitionTarget = (
  database: DatabaseSync,
  certificateId: string
): CertificateRecognitionTarget | null => {
  const row = database
    .prepare(
      `
      SELECT id,
             status,
             processed_path
      FROM certificates
      WHERE id = ?
      `
    )
    .get(certificateId) as
    | {
        id: string;
        status: CertificateStatus;
        processed_path: string | null;
      }
    | undefined;

  if (!row) {
    return null;
  }

  return {
    id: row.id,
    status: row.status,
    processedPath: row.processed_path
  };
};

export type RecognitionAttemptSnapshotInput = {
  certificateId: string;
  baseUrl: string;
  apiKeySnapshot: string;
  model: string;
  promptVersion: string;
  preprocessVersion: string;
};

export type RecognitionAttemptRow = {
  id: string;
  attemptNo: number;
};

export const createRecognitionAttempt = (
  database: DatabaseSync,
  input: RecognitionAttemptSnapshotInput
): RecognitionAttemptRow => {
  const now = new Date().toISOString();
  const attemptId = randomUUID();
  const maxAttemptRow = database
    .prepare(
      "SELECT COALESCE(MAX(attempt_no), 0) AS max_attempt_no FROM recognition_attempts WHERE certificate_id = ?"
    )
    .get(input.certificateId) as { max_attempt_no: number };
  const attemptNo = Number(maxAttemptRow.max_attempt_no) + 1;

  database
    .prepare(
      `
      INSERT INTO recognition_attempts(
        id,
        certificate_id,
        attempt_no,
        base_url,
        api_key_snapshot,
        model,
        prompt_version,
        preprocess_version,
        created_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
      `
    )
    .run(
      attemptId,
      input.certificateId,
      attemptNo,
      input.baseUrl,
      input.apiKeySnapshot,
      input.model,
      input.promptVersion,
      input.preprocessVersion,
      now
    );

  database
    .prepare(
      `
      UPDATE certificates
      SET current_attempt_id = ?,
          updated_at = ?
      WHERE id = ?
      `
    )
    .run(attemptId, now, input.certificateId);

  return {
    id: attemptId,
    attemptNo
  };
};

export const finalizeRecognitionAttempt = (
  database: DatabaseSync,
  attemptId: string,
  input: {
    rawResponse: string | null;
    parsedResult: string | null;
    errorMessage: string | null;
  }
): void => {
  database
    .prepare(
      `
      UPDATE recognition_attempts
      SET raw_response = ?,
          parsed_result = ?,
          error_message = ?
      WHERE id = ?
      `
    )
    .run(input.rawResponse, input.parsedResult, input.errorMessage, attemptId);
};

export const setCertificateRecognitionResult = (
  database: DatabaseSync,
  certificateId: string,
  attemptId: string,
  recognition: RecognitionFields,
  mappingStatus: MappingStatus,
  studentSnapshot: StudentSnapshot | null
): void => {
  database
    .prepare(
      `
      UPDATE certificates
      SET recognized_name = ?,
          award_name = ?,
          award_date_text = ?,
          award_date_precision = ?,
          awarding_org = ?,
          region_level = ?,
           award_level = ?,
           award_category = ?,
           record_content = ?,
          mapping_status = ?,
          student_name = ?,
          student_user = ?,
          student_class = ?,
          current_attempt_id = ?,
          updated_at = ?
      WHERE id = ?
      `
    )
    .run(
      recognition.recognizedName,
      recognition.awardName,
      recognition.awardDateText,
      recognition.awardDatePrecision,
      recognition.awardingOrg,
      recognition.regionLevel,
      recognition.awardLevel,
      recognition.awardCategory,
      recognition.recordContent,
      mappingStatus,
      studentSnapshot?.name ?? null,
      studentSnapshot?.user ?? null,
      studentSnapshot?.className ?? null,
      attemptId,
      new Date().toISOString(),
      certificateId
    );
};

export type ReviewFieldsInput = {
  studentName: string;
  studentUser: string;
  studentClass: string;
  awardName: string;
  awardDateText: string;
  awardDatePrecision: "month" | "day";
  regionLevel: string;
  awardLevel: string;
  awardCategory: AwardCategory;
  awardingOrg: string;
  recordContent: string;
};

export const updateCertificateReviewFields = (
  database: DatabaseSync,
  certificateId: string,
  input: ReviewFieldsInput
): boolean => {
  const now = new Date().toISOString();
  const hasStudentSnapshot =
    input.studentName.trim().length > 0 &&
    input.studentUser.trim().length > 0 &&
    input.studentClass.trim().length > 0;
  const mappingStatus: MappingStatus = hasStudentSnapshot ? "matched" : "unmatched";

  const result = database
    .prepare(
      `
      UPDATE certificates
      SET recognized_name = ?,
          award_name = ?,
          award_date_text = ?,
          award_date_precision = ?,
          awarding_org = ?,
          region_level = ?,
           award_level = ?,
           award_category = ?,
           record_content = ?,
          mapping_status = ?,
          student_name = ?,
          student_user = ?,
          student_class = ?,
          updated_at = ?
      WHERE id = ?
      `
    )
    .run(
      input.studentName,
      input.awardName,
      input.awardDateText,
      input.awardDatePrecision,
      input.awardingOrg,
      input.regionLevel,
      input.awardLevel,
      input.awardCategory,
      input.recordContent,
      mappingStatus,
      input.studentName,
      input.studentUser,
      input.studentClass,
      now,
      certificateId
    );

  return Number(result.changes) > 0;
};

export type CertificateDetail = {
  id: string;
  status: CertificateStatus;
  originalPath: string;
  processedPath: string | null;
  originalFilename: string | null;
  originalFileSizeBytes: number | null;
  processedFileSizeBytes: number | null;
  latestElapsedMs: number | null;
  mappingStatus: MappingStatus | null;
  studentSnapshot: { name: string; user: string; class: string } | null;
  currentRecognition: RecognitionFields | null;
  createdAt: string;
  updatedAt: string;
};

export const getCertificateDetailById = (
  database: DatabaseSync,
  certificateId: string
): CertificateDetail | null => {
  const row = database
    .prepare(
      `
      SELECT id,
             status,
             original_path,
             processed_path,
             original_filename,
             original_file_size_bytes,
             processed_file_size_bytes,
             mapping_status,
             student_name,
             student_user,
             student_class,
             recognized_name,
             award_name,
             award_date_text,
             award_date_precision,
             awarding_org,
             region_level,
             award_level,
             award_category,
             record_content,
             (
               SELECT rj.started_at
               FROM recognition_jobs rj
               WHERE rj.certificate_id = certificates.id
               ORDER BY rj.created_at DESC
               LIMIT 1
             ) AS latest_started_at,
             (
               SELECT rj.finished_at
               FROM recognition_jobs rj
               WHERE rj.certificate_id = certificates.id
               ORDER BY rj.created_at DESC
               LIMIT 1
             ) AS latest_finished_at,
             created_at,
             updated_at
      FROM certificates
      WHERE id = ?
      `
    )
    .get(certificateId) as
    | {
        id: string;
        status: CertificateStatus;
        original_path: string;
        processed_path: string | null;
        original_filename: string | null;
        original_file_size_bytes: number | null;
        processed_file_size_bytes: number | null;
        mapping_status: MappingStatus | null;
        student_name: string | null;
        student_user: string | null;
        student_class: string | null;
        recognized_name: string | null;
        award_name: string | null;
        award_date_text: string | null;
        award_date_precision: "month" | "day" | null;
        awarding_org: string | null;
        region_level: string | null;
        award_level: string | null;
        award_category: AwardCategory | null;
        record_content: string | null;
        latest_started_at: string | null;
        latest_finished_at: string | null;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  if (!row) {
    return null;
  }

  let currentRecognition: RecognitionFields | null = null;
  if (
    row.recognized_name !== null &&
    row.award_name !== null &&
    row.award_date_text !== null &&
    row.award_date_precision !== null &&
    row.awarding_org !== null &&
    row.region_level !== null &&
    row.award_level !== null &&
    row.award_category !== null &&
    row.record_content !== null
  ) {
    currentRecognition = {
      recognizedName: row.recognized_name,
      awardName: row.award_name,
      awardDateText: row.award_date_text,
      awardDatePrecision: row.award_date_precision,
      awardingOrg: row.awarding_org,
      regionLevel: row.region_level,
      awardLevel: row.award_level,
      awardCategory: row.award_category,
      recordContent: row.record_content
    };
  }

  const studentSnapshot =
    row.student_name && row.student_user && row.student_class
      ? {
          name: row.student_name,
          user: row.student_user,
          class: row.student_class
        }
      : null;

  return {
    id: row.id,
    status: row.status,
    originalPath: row.original_path,
    processedPath: row.processed_path,
    originalFilename: row.original_filename,
    originalFileSizeBytes: row.original_file_size_bytes,
    processedFileSizeBytes: row.processed_file_size_bytes,
    latestElapsedMs:
      row.latest_started_at && row.latest_finished_at
        ? Math.max(0, Date.parse(row.latest_finished_at) - Date.parse(row.latest_started_at))
        : null,
    mappingStatus: row.mapping_status,
    studentSnapshot,
    currentRecognition,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
};
