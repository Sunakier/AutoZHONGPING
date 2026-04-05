export type CertificateStatus =
  | "uploaded"
  | "preprocessing"
  | "queued"
  | "recognizing"
  | "needs_review"
  | "failed"
  | "reviewed_confirmed"
  | "reviewed_corrected"
  | "deleted";

export type MappingStatus = "matched" | "unmatched" | "ambiguous";
export type AwardCategory = "身心健康" | "思想品德" | "学业成就" | "艺术素养";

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
  studentSnapshot: {
    name: string;
    user: string;
    class: string;
  } | null;
  currentRecognition: {
    recognizedName: string;
    awardName: string;
    awardDateText: string;
    awardDatePrecision: "month" | "day";
    awardingOrg: string;
    regionLevel: string;
    awardLevel: string;
    awardCategory: AwardCategory;
    recordContent: string;
  } | null;
  createdAt: string;
  updatedAt: string;
};

export type ReviewUpdatePayload = {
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

export type FailureDetail = {
  certificateId: string;
  status: CertificateStatus;
  hasFailure: boolean;
  reason: string;
  source: "recognition_attempt" | "upload_or_preprocess";
  occurredAt: string | null;
};

export type UploadOutcome = {
  certificateId: string;
  status: "queued" | "failed" | "skipped";
  originalFilename: string;
  message?: string;
};
