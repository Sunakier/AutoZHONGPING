import { FastifyInstance } from "fastify";
import { getDatabase } from "../../db/connection.js";
import {
  createCertificate,
  getCertificateDetailById,
  getCertificateRecognitionTarget,
  transitionCertificateStatus
} from "./repository.js";
import type { AwardCategory } from "./repository.js";
import { updateCertificateReviewFields } from "./repository.js";
import {
  enqueueRecognitionJob,
  RecognizeJobValidationError
} from "../recognition/service.js";
import { getActiveRecognitionJobByCertificateId } from "../recognition/queue-repository.js";
import {
  CERTIFICATE_STATUSES,
  CertificateStatus,
  InvalidStatusTransitionError,
  isCertificateStatus
} from "./status-machine.js";

type CreateCertificateBody = {
  originalPath?: string;
  processedPath?: string;
  fileHash?: string;
  status?: string;
  awardDateText?: string;
  awardDatePrecision?: "month" | "day";
};

type TransitionStatusBody = {
  status?: string;
};

type ReviewUpdateBody = {
  studentName?: string;
  studentUser?: string;
  studentClass?: string;
  awardName?: string;
  awardDateText?: string;
  awardDatePrecision?: "month" | "day";
  regionLevel?: string;
  awardLevel?: string;
  awardCategory?: AwardCategory;
  awardingOrg?: string;
  recordContent?: string;
};

const AWARD_DATE_PRECISIONS = new Set(["month", "day"]);
const AWARD_CATEGORIES = new Set<AwardCategory>(["身心健康", "思想品德", "学业成就", "艺术素养"]);
const MANUAL_AWARDING_ORG_MAX_LENGTH = 30;
const MANUAL_RECORD_CONTENT_MAX_LENGTH = 100;

const collectMissingReviewFields = (
  detail: NonNullable<ReturnType<typeof getCertificateDetailById>>
): string[] => {
  const missing: string[] = [];
  const student = detail.studentSnapshot;
  const recognition = detail.currentRecognition;

  const hasText = (value: string | null | undefined): boolean => {
    return typeof value === "string" && value.trim().length > 0;
  };

  if (!student || !hasText(student.name)) {
    missing.push("studentName");
  }
  if (!student || !hasText(student.user)) {
    missing.push("studentUser");
  }
  if (!student || !hasText(student.class)) {
    missing.push("studentClass");
  }

  if (!recognition || !hasText(recognition.awardName)) {
    missing.push("awardName");
  }
  if (!recognition || !hasText(recognition.awardDateText)) {
    missing.push("awardDateText");
  }
  if (!recognition || !hasText(recognition.regionLevel)) {
    missing.push("regionLevel");
  }
  if (!recognition || !hasText(recognition.awardLevel)) {
    missing.push("awardLevel");
  }
  if (!recognition || !hasText(recognition.awardCategory)) {
    missing.push("awardCategory");
  }
  if (!recognition || !hasText(recognition.awardingOrg)) {
    missing.push("awardingOrg");
  }
  return missing;
};

const transitionToDeleted = (certificateId: string): { id: string; status: CertificateStatus } | null => {
  const database = getDatabase();
  const target = getCertificateRecognitionTarget(database, certificateId);
  if (!target) {
    return null;
  }

  if (target.status === "deleted") {
    return {
      id: certificateId,
      status: "deleted"
    };
  }

  if (
    target.status === "needs_review" ||
    target.status === "failed" ||
    target.status === "reviewed_confirmed" ||
    target.status === "reviewed_corrected"
  ) {
    return transitionCertificateStatus(database, certificateId, "deleted");
  }

  if (target.status === "uploaded") {
    transitionCertificateStatus(database, certificateId, "preprocessing");
    transitionCertificateStatus(database, certificateId, "failed");
    return transitionCertificateStatus(database, certificateId, "deleted");
  }

  if (target.status === "preprocessing" || target.status === "queued" || target.status === "recognizing") {
    transitionCertificateStatus(database, certificateId, "failed");
    return transitionCertificateStatus(database, certificateId, "deleted");
  }

  return transitionCertificateStatus(database, certificateId, "deleted");
};

export const registerCertificateRoutes = (app: FastifyInstance): void => {
  app.get("/api/meta/statuses", async () => {
    return { statuses: CERTIFICATE_STATUSES };
  });

  app.post<{ Body: CreateCertificateBody }>("/api/certificates", async (request, reply) => {
    const { originalPath, processedPath, fileHash, status, awardDateText, awardDatePrecision } =
      request.body;
    let validatedStatus: CertificateStatus | undefined;

    if (!originalPath || !fileHash) {
      return reply.status(400).send({
        code: "INVALID_REQUEST",
        message: "originalPath and fileHash are required"
      });
    }

    if (status !== undefined) {
      if (!isCertificateStatus(status)) {
        return reply.status(400).send({
          code: "INVALID_STATUS",
          message: `status must be one of: ${CERTIFICATE_STATUSES.join(",")}`
        });
      }

      validatedStatus = status;
    }

    if (
      awardDatePrecision &&
      !AWARD_DATE_PRECISIONS.has(awardDatePrecision)
    ) {
      return reply.status(400).send({
        code: "INVALID_AWARD_DATE_PRECISION",
        message: "awardDatePrecision must be one of: month,day"
      });
    }

    const created = createCertificate(getDatabase(), {
      originalPath,
      processedPath,
      fileHash,
      status: validatedStatus,
      awardDateText,
      awardDatePrecision
    });

    return reply.status(201).send(created);
  });

  app.patch<{ Params: { id: string }; Body: TransitionStatusBody }>(
    "/api/certificates/:id/status",
    async (request, reply) => {
      const { id } = request.params;
      const { status } = request.body;

      if (!status || !isCertificateStatus(status)) {
        return reply.status(400).send({
          code: "INVALID_STATUS",
          message: `status must be one of: ${CERTIFICATE_STATUSES.join(",")}`
        });
      }

      try {
        const target = getCertificateRecognitionTarget(getDatabase(), id);
        if (!target) {
          return reply.status(404).send({
            code: "CERTIFICATE_NOT_FOUND",
            message: `Certificate not found: ${id}`
          });
        }

        if (target.status === status) {
          return reply.send({ id, status: target.status });
        }

        if (status === "reviewed_confirmed") {
          const detail = getCertificateDetailById(getDatabase(), id);
          if (!detail) {
            return reply.status(404).send({
              code: "CERTIFICATE_NOT_FOUND",
              message: `Certificate not found: ${id}`
            });
          }

          const missingFields = collectMissingReviewFields(detail);
          if (missingFields.length > 0) {
            return reply.status(409).send({
              code: "INCOMPLETE_REVIEW_FIELDS",
              message: `Manual correction required before confirmation: ${missingFields.join(",")}`,
              missingFields
            });
          }
        }

        const updated =
          status === "deleted"
            ? transitionToDeleted(id)
            : transitionCertificateStatus(getDatabase(), id, status);
        if (!updated) {
          return reply.status(404).send({
            code: "CERTIFICATE_NOT_FOUND",
            message: `Certificate not found: ${id}`
          });
        }

        return reply.send(updated);
      } catch (error) {
        if (error instanceof InvalidStatusTransitionError) {
          return reply.status(409).send({
            code: error.code,
            message: error.message
          });
        }

        throw error;
      }
    }
  );

  app.get<{ Params: { id: string } }>("/api/certificates/:id", async (request, reply) => {
    const detail = getCertificateDetailById(getDatabase(), request.params.id);
    if (!detail) {
      return reply.status(404).send({
        code: "CERTIFICATE_NOT_FOUND",
        message: `Certificate not found: ${request.params.id}`
      });
    }

    return reply.send(detail);
  });

  app.patch<{ Params: { id: string }; Body: ReviewUpdateBody }>(
    "/api/certificates/:id/review",
    async (request, reply) => {
      const target = getCertificateRecognitionTarget(getDatabase(), request.params.id);
      if (!target) {
        return reply.status(404).send({
          code: "CERTIFICATE_NOT_FOUND",
          message: `Certificate not found: ${request.params.id}`
        });
      }

      if (
        target.status !== "needs_review" &&
        target.status !== "failed" &&
        target.status !== "reviewed_confirmed" &&
        target.status !== "reviewed_corrected"
      ) {
        return reply.status(409).send({
          code: "INVALID_CERTIFICATE_STATUS",
          message: `Certificate status must be needs_review|failed|reviewed_confirmed|reviewed_corrected, received: ${target.status}`
        });
      }

      const body = request.body ?? {};
      if (
        typeof body.studentName !== "string" ||
        typeof body.studentUser !== "string" ||
        typeof body.studentClass !== "string" ||
        typeof body.awardName !== "string" ||
        typeof body.awardDateText !== "string" ||
        typeof body.awardDatePrecision !== "string" ||
        typeof body.regionLevel !== "string" ||
        typeof body.awardLevel !== "string" ||
        typeof body.awardCategory !== "string" ||
        typeof body.awardingOrg !== "string" ||
        typeof body.recordContent !== "string"
      ) {
        return reply.status(400).send({
          code: "INVALID_REQUEST",
          message: "All review fields are required"
        });
      }

      if (!AWARD_DATE_PRECISIONS.has(body.awardDatePrecision)) {
        return reply.status(400).send({
          code: "INVALID_AWARD_DATE_PRECISION",
          message: "awardDatePrecision must be one of: month,day"
        });
      }

      if (!AWARD_CATEGORIES.has(body.awardCategory as AwardCategory)) {
        return reply.status(400).send({
          code: "INVALID_AWARD_CATEGORY",
          message: "awardCategory must be one of: 身心健康,思想品德,学业成就,艺术素养"
        });
      }

      const awardingOrg = body.awardingOrg.trim();
      if (awardingOrg.length > MANUAL_AWARDING_ORG_MAX_LENGTH) {
        return reply.status(400).send({
          code: "INVALID_FIELD_LENGTH",
          message: `awardingOrg length must be <= ${MANUAL_AWARDING_ORG_MAX_LENGTH}`
        });
      }

      const recordContent = body.recordContent.trim();
      if (recordContent.length > MANUAL_RECORD_CONTENT_MAX_LENGTH) {
        return reply.status(400).send({
          code: "INVALID_FIELD_LENGTH",
          message: `recordContent length must be <= ${MANUAL_RECORD_CONTENT_MAX_LENGTH}`
        });
      }

      const updated = updateCertificateReviewFields(getDatabase(), request.params.id, {
        studentName: body.studentName.trim(),
        studentUser: body.studentUser.trim(),
        studentClass: body.studentClass.trim(),
        awardName: body.awardName.trim(),
        awardDateText: body.awardDateText.trim(),
        awardDatePrecision: body.awardDatePrecision,
        regionLevel: body.regionLevel.trim(),
        awardLevel: body.awardLevel.trim(),
        awardCategory: body.awardCategory,
        awardingOrg,
        recordContent
      });

      if (!updated) {
        return reply.status(404).send({
          code: "CERTIFICATE_NOT_FOUND",
          message: `Certificate not found: ${request.params.id}`
        });
      }

      const latestStatus = getCertificateRecognitionTarget(getDatabase(), request.params.id)?.status;
      if (
        latestStatus === "needs_review" ||
        latestStatus === "failed" ||
        latestStatus === "reviewed_confirmed"
      ) {
        transitionCertificateStatus(getDatabase(), request.params.id, "reviewed_corrected");
      }

      const detail = getCertificateDetailById(getDatabase(), request.params.id);
      return reply.send(detail);
    }
  );

  app.post<{ Params: { id: string } }>("/api/certificates/:id/re-recognize", async (request, reply) => {
    const database = getDatabase();

    try {
      database.exec("BEGIN IMMEDIATE");

      const target = getCertificateRecognitionTarget(database, request.params.id);
      if (!target) {
        throw new RecognizeJobValidationError(
          "CERTIFICATE_NOT_FOUND",
          `Certificate not found: ${request.params.id}`
        );
      }

      if (
        target.status !== "needs_review" &&
        target.status !== "failed" &&
        target.status !== "reviewed_confirmed" &&
        target.status !== "reviewed_corrected" &&
        target.status !== "queued" &&
        target.status !== "recognizing"
      ) {
        throw new RecognizeJobValidationError(
          "INVALID_CERTIFICATE_STATUS",
          `Certificate status must be needs_review|failed|reviewed_confirmed|reviewed_corrected|queued|recognizing, received: ${target.status}`
        );
      }

      if (target.status === "recognizing") {
        const active = getActiveRecognitionJobByCertificateId(database, request.params.id);
        if (active) {
          request.log.warn(
            {
              certificateId: request.params.id,
              activeJobId: active.id,
              activeJobStatus: active.status
            },
            "re-recognize requested while recognition is still in progress"
          );
          database.exec("COMMIT");
          return reply.status(202).send({
            jobId: active.id,
            certificateId: active.certificateId,
            status: active.status,
            attemptNo: active.attemptNo,
            idempotencyKey: active.idempotencyKey,
            duplicate: true,
            inProgress: true,
            message: "Recognition is still in progress"
          });
        }

        request.log.warn(
          { certificateId: request.params.id },
          "recognizing status without active job, recovering to failed before requeue"
        );
        transitionCertificateStatus(database, request.params.id, "failed");
      }

      if (target.status !== "queued") {
        transitionCertificateStatus(database, request.params.id, "queued");
      }
      const queued = enqueueRecognitionJob(request.params.id);
      database.exec("COMMIT");
      return reply.status(202).send(queued);
    } catch (error) {
      try {
        database.exec("ROLLBACK");
      } catch {
      }

      if (error instanceof RecognizeJobValidationError) {
        request.log.warn(
          {
            certificateId: request.params.id,
            code: error.code,
            reason: error.message
          },
          "re-recognize request rejected"
        );
        const statusCode =
          error.code === "CERTIFICATE_NOT_FOUND"
            ? 404
            : error.code === "INVALID_CERTIFICATE_STATUS"
              ? 409
              : 400;
        return reply.status(statusCode).send({
          code: error.code,
          message: error.message
        });
      }

      throw error;
    }
  });
};
