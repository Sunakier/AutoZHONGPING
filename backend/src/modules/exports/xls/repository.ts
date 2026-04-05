import { DatabaseSync } from "node:sqlite";

export type ExportableCertificate = {
  id: string;
  studentName: string;
  studentUser: string;
  studentClass: string;
  awardName: string;
  awardDateText: string;
  regionLevel: string;
  awardLevel: string;
  awardCategory: "身心健康" | "思想品德" | "学业成就" | "艺术素养" | "";
  awardingOrg: string;
  recordContent: string;
};

export type ExportBatchRecord = {
  id: string;
  filePath: string;
  certificateIds: string[];
  rowCount: number;
  fileHash: string;
  generatedAt: string;
  zipFilePath: string | null;
  zipFileHash: string | null;
  zipEntryCount: number | null;
  zipGeneratedAt: string | null;
  zipLastRebuildReason: string | null;
};

export type ExportBatchOriginalImageRecord = {
  certificateId: string;
  originalPath: string;
  processedPath: string | null;
  originalFilename: string | null;
  studentName: string | null;
  recognizedName: string | null;
  awardName: string | null;
  awardDateText: string | null;
  awardCategory: "身心健康" | "思想品德" | "学业成就" | "艺术素养" | null;
};

const REVIEWED_EXPORT_STATUSES = ["reviewed_confirmed", "reviewed_corrected"];

export const listExportableCertificates = (
  database: DatabaseSync,
  certificateIds?: string[]
): ExportableCertificate[] => {
  const hasFilter = Array.isArray(certificateIds) && certificateIds.length > 0;
  const placeholders = hasFilter ? certificateIds.map(() => "?").join(",") : "";

  const sql = hasFilter
    ? `
      SELECT id,
             student_name,
             student_user,
             student_class,
             award_name,
             award_date_text,
             region_level,
             award_level,
             award_category,
             awarding_org,
             record_content
      FROM certificates
      WHERE status IN (?, ?)
        AND is_deleted = 0
        AND id IN (${placeholders})
      ORDER BY created_at ASC,
               id ASC
      `
    : `
      SELECT id,
             student_name,
             student_user,
             student_class,
             award_name,
             award_date_text,
             region_level,
             award_level,
             award_category,
             awarding_org,
             record_content
      FROM certificates
      WHERE status IN (?, ?)
        AND is_deleted = 0
      ORDER BY created_at ASC,
               id ASC
      `;

  const args = hasFilter
    ? [...REVIEWED_EXPORT_STATUSES, ...(certificateIds as string[])]
    : [...REVIEWED_EXPORT_STATUSES];

  const rows = database
    .prepare(sql)
    .all(...args) as Array<{
    id: string;
    student_name: string | null;
    student_user: string | null;
    student_class: string | null;
    award_name: string | null;
    award_date_text: string | null;
    region_level: string | null;
    award_level: string | null;
    award_category: "身心健康" | "思想品德" | "学业成就" | "艺术素养" | null;
    awarding_org: string | null;
    record_content: string | null;
  }>;

  return rows.map((row) => ({
    id: row.id,
    studentName: row.student_name ?? "",
    studentUser: row.student_user ?? "",
    studentClass: row.student_class ?? "",
    awardName: row.award_name ?? "",
    awardDateText: row.award_date_text ?? "",
    regionLevel: row.region_level ?? "",
    awardLevel: row.award_level ?? "",
    awardCategory: row.award_category ?? "",
    awardingOrg: row.awarding_org ?? "",
    recordContent: row.record_content ?? ""
  }));
};

export const createExportBatch = (
  database: DatabaseSync,
  input: {
    id: string;
    filePath: string;
    certificateIds: string[];
    rowCount: number;
    fileHash: string;
    generatedAt: string;
  }
): ExportBatchRecord => {
  database
    .prepare(
      `
      INSERT INTO export_batches(
        id,
        file_path,
        certificate_ids_json,
        row_count,
        file_hash,
        created_at
      ) VALUES(?, ?, ?, ?, ?, ?)
      `
    )
    .run(
      input.id,
      input.filePath,
      JSON.stringify(input.certificateIds),
      input.rowCount,
      input.fileHash,
      input.generatedAt
    );

  return {
    id: input.id,
    filePath: input.filePath,
    certificateIds: input.certificateIds,
    rowCount: input.rowCount,
    fileHash: input.fileHash,
    generatedAt: input.generatedAt,
    zipFilePath: null,
    zipFileHash: null,
    zipEntryCount: null,
    zipGeneratedAt: null,
    zipLastRebuildReason: null
  };
};

export const getExportBatchById = (
  database: DatabaseSync,
  exportBatchId: string
): ExportBatchRecord | null => {
  const row = database
    .prepare(
      `
      SELECT id,
             file_path,
             certificate_ids_json,
             row_count,
             file_hash,
             created_at,
             zip_file_path,
             zip_file_hash,
             zip_entry_count,
             zip_generated_at,
             zip_last_rebuild_reason
      FROM export_batches
      WHERE id = ?
      `
    )
    .get(exportBatchId) as
    | {
        id: string;
        file_path: string;
        certificate_ids_json: string;
        row_count: number;
        file_hash: string | null;
        created_at: string;
        zip_file_path: string | null;
        zip_file_hash: string | null;
        zip_entry_count: number | null;
        zip_generated_at: string | null;
        zip_last_rebuild_reason: string | null;
      }
    | undefined;

  if (!row || !row.file_hash) {
    return null;
  }

  let certificateIds: string[] = [];
  try {
    const parsed = JSON.parse(row.certificate_ids_json);
    if (Array.isArray(parsed)) {
      certificateIds = parsed.filter((value): value is string => typeof value === "string");
    }
  } catch {
    certificateIds = [];
  }

  return {
    id: row.id,
    filePath: row.file_path,
    certificateIds,
    rowCount: row.row_count,
    fileHash: row.file_hash,
    generatedAt: row.created_at,
    zipFilePath: row.zip_file_path,
    zipFileHash: row.zip_file_hash,
    zipEntryCount: row.zip_entry_count,
    zipGeneratedAt: row.zip_generated_at,
    zipLastRebuildReason: row.zip_last_rebuild_reason
  };
};

export const listOriginalImagesForExportBatch = (
  database: DatabaseSync,
  certificateIds: string[]
): ExportBatchOriginalImageRecord[] => {
  if (certificateIds.length === 0) {
    return [];
  }

  const placeholders = certificateIds.map(() => "?").join(",");
  const rows = database
    .prepare(
      `
      SELECT id,
             original_path,
             processed_path,
             original_filename,
             student_name,
             recognized_name,
             award_name,
             award_date_text,
             award_category
      FROM certificates
      WHERE id IN (${placeholders})
      `
    )
    .all(...certificateIds) as Array<{
    id: string;
    original_path: string;
    processed_path: string | null;
    original_filename: string | null;
    student_name: string | null;
    recognized_name: string | null;
    award_name: string | null;
    award_date_text: string | null;
    award_category: "身心健康" | "思想品德" | "学业成就" | "艺术素养" | null;
  }>;

  const rowMap = new Map(rows.map((row) => [row.id, row]));
  return certificateIds
    .map((certificateId) => {
      const row = rowMap.get(certificateId);
      if (!row || !row.original_path) {
        return null;
      }

      return {
        certificateId,
        originalPath: row.original_path,
        processedPath: row.processed_path,
        originalFilename: row.original_filename,
        studentName: row.student_name,
        recognizedName: row.recognized_name,
        awardName: row.award_name,
        awardDateText: row.award_date_text,
        awardCategory: row.award_category
      };
    })
    .filter((record): record is ExportBatchOriginalImageRecord => record !== null);
};

export const updateExportBatchZipMetadata = (
  database: DatabaseSync,
  input: {
    exportBatchId: string;
    zipFilePath: string;
    zipFileHash: string;
    zipEntryCount: number;
    zipGeneratedAt: string;
    zipLastRebuildReason: string | null;
  }
): void => {
  database
    .prepare(
      `
      UPDATE export_batches
      SET zip_file_path = ?,
          zip_file_hash = ?,
          zip_entry_count = ?,
          zip_generated_at = ?,
          zip_last_rebuild_reason = ?
      WHERE id = ?
      `
    )
    .run(
      input.zipFilePath,
      input.zipFileHash,
      input.zipEntryCount,
      input.zipGeneratedAt,
      input.zipLastRebuildReason,
      input.exportBatchId
    );
};
