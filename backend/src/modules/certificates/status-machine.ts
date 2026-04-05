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

const STATUS_SET = new Set<string>(CERTIFICATE_STATUSES);

const STATUS_TRANSITIONS: Record<CertificateStatus, ReadonlySet<CertificateStatus>> = {
  uploaded: new Set(["preprocessing"]),
  preprocessing: new Set(["queued", "failed"]),
  queued: new Set(["recognizing", "failed"]),
  recognizing: new Set(["needs_review", "failed"]),
  needs_review: new Set(["queued", "reviewed_confirmed", "reviewed_corrected", "deleted"]),
  failed: new Set(["queued", "reviewed_confirmed", "reviewed_corrected", "deleted"]),
  reviewed_confirmed: new Set(["queued", "reviewed_corrected", "deleted"]),
  reviewed_corrected: new Set(["queued", "reviewed_confirmed", "deleted"]),
  deleted: new Set([])
};

export const isCertificateStatus = (value: string): value is CertificateStatus => {
  return STATUS_SET.has(value);
};

export const canTransitionStatus = (
  from: CertificateStatus,
  to: CertificateStatus
): boolean => {
  const allowedTargets = STATUS_TRANSITIONS[from];
  return allowedTargets.has(to);
};

export class InvalidStatusTransitionError extends Error {
  readonly code = "INVALID_STATUS_TRANSITION";

  constructor(from: CertificateStatus, to: CertificateStatus) {
    super(`Invalid certificate status transition: ${from} -> ${to}`);
    this.name = "InvalidStatusTransitionError";
  }
}

export const assertValidStatusTransition = (
  from: CertificateStatus,
  to: CertificateStatus
): void => {
  if (!canTransitionStatus(from, to)) {
    throw new InvalidStatusTransitionError(from, to);
  }
};
