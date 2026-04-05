export const CERTIFICATE_STATUSES = [
  "uploaded",
  "preprocessing",
  "queued",
  "recognizing",
  "needs_review",
  "failed",
  "reviewed_confirmed",
  "reviewed_corrected",
  "deleted"
] as const;

export type CertificateStatus = (typeof CERTIFICATE_STATUSES)[number];

export const AWARD_DATE_PRECISIONS = ["month", "day"] as const;
export type AwardDatePrecision = (typeof AWARD_DATE_PRECISIONS)[number];
