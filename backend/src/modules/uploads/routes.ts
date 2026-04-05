import { MultipartFile } from "@fastify/multipart";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { FastifyInstance } from "fastify";
import { STORAGE_ROOT } from "../../db/paths.js";
import { getDatabase } from "../../db/connection.js";
import {
  createCertificate,
  findCertificateByFileHash,
  getCertificateStatusById,
  listUploads,
  setCertificateFileSizeMetrics,
  setCertificateOriginalPath,
  setCertificateProcessedPath,
  transitionCertificateStatus
} from "../certificates/repository.js";
import { preprocessToJpeg } from "../preprocess/image-preprocess.js";
import { enqueueRecognitionJob } from "../recognition/service.js";

type UploadSuccess = {
  certificateId: string;
  status: "queued";
  originalFilename: string;
  originalPath: string;
  processedPath: string;
};

type UploadFailure = {
  certificateId: string;
  originalFilename: string;
  status: "failed";
  message: string;
};

type UploadSkipped = {
  certificateId: string;
  originalFilename: string;
  status: "skipped";
  message: string;
};

const DEFAULT_LIST_LIMIT = 100;

const toStorageAbsolutePath = (relativePath: string): string => {
  return path.join(STORAGE_ROOT, ...relativePath.split("/"));
};

const resolveOriginalExtension = (filename: string): string => {
  const extension = path.extname(filename).trim().toLowerCase();
  return extension.length > 0 ? extension : ".bin";
};

const ensureFailureStatus = async (certificateId: string): Promise<void> => {
  const database = getDatabase();
  const currentStatus = getCertificateStatusById(database, certificateId);
  if (!currentStatus) {
    return;
  }

  if (currentStatus === "uploaded") {
    transitionCertificateStatus(database, certificateId, "preprocessing");
  }

  const transitionedStatus = getCertificateStatusById(database, certificateId);
  if (transitionedStatus === "preprocessing" || transitionedStatus === "queued") {
    transitionCertificateStatus(database, certificateId, "failed");
  }
};

const processUploadFile = async (
  file: MultipartFile
): Promise<
  | { ok: true; value: UploadSuccess }
  | { ok: false; value: UploadFailure }
  | { ok: "skipped"; value: UploadSkipped }
> => {
  const originalFilename = file.filename || "upload.bin";
  const originalExtension = resolveOriginalExtension(originalFilename);
  const fileBuffer = await file.toBuffer();
  const fileHash = createHash("sha256").update(fileBuffer).digest("hex");
  const duplicated = findCertificateByFileHash(getDatabase(), fileHash);
  if (duplicated) {
    return {
      ok: "skipped",
      value: {
        certificateId: duplicated.id,
        originalFilename,
        status: "skipped",
        message: "检测到重复图片，已自动跳过"
      }
    };
  }

  const certificate = createCertificate(getDatabase(), {
    originalPath: "",
    fileHash,
    originalFilename
  });

  const certificateId = certificate.id;
  const originalPath = `originals/${certificateId}/original${originalExtension}`;
  const processedPath = `processed/${certificateId}/processed.jpg`;
  const originalAbsolutePath = toStorageAbsolutePath(originalPath);
  const processedAbsolutePath = toStorageAbsolutePath(processedPath);

  setCertificateOriginalPath(getDatabase(), certificateId, originalPath);

  try {
    if (!file.mimetype || !file.mimetype.startsWith("image/")) {
      throw new Error("Uploaded file must be an image");
    }

    await mkdir(path.dirname(originalAbsolutePath), { recursive: true });
    await writeFile(originalAbsolutePath, fileBuffer, { flag: "wx" });
    setCertificateFileSizeMetrics(getDatabase(), certificateId, {
      originalFileSizeBytes: fileBuffer.byteLength
    });

    transitionCertificateStatus(getDatabase(), certificateId, "preprocessing");

    await mkdir(path.dirname(processedAbsolutePath), { recursive: true });
    const preprocessResult = await preprocessToJpeg(fileBuffer, processedAbsolutePath);

    setCertificateProcessedPath(getDatabase(), certificateId, processedPath);
    setCertificateFileSizeMetrics(getDatabase(), certificateId, {
      processedFileSizeBytes: preprocessResult.processedSizeBytes
    });
    transitionCertificateStatus(getDatabase(), certificateId, "queued");
    enqueueRecognitionJob(certificateId);

    return {
      ok: true,
      value: {
        certificateId,
        status: "queued",
        originalFilename,
        originalPath,
        processedPath
      }
    };
  } catch (error) {
    await ensureFailureStatus(certificateId);
    await rm(processedAbsolutePath, { force: true });

    const message = error instanceof Error ? error.message : "Image preprocessing failed";
    return {
      ok: false,
      value: {
        certificateId,
        originalFilename,
        status: "failed",
        message
      }
    };
  }
};

export const registerUploadRoutes = (app: FastifyInstance): void => {
  app.post("/api/uploads", async (request, reply) => {
    const successes: UploadSuccess[] = [];
    const failures: UploadFailure[] = [];
    const skipped: UploadSkipped[] = [];
    let hasAtLeastOneFile = false;

    for await (const part of request.parts()) {
      if (part.type === "file") {
        hasAtLeastOneFile = true;
        const result = await processUploadFile(part);
        if (result.ok === true) {
          successes.push(result.value);
          continue;
        }

        if (result.ok === "skipped") {
          skipped.push(result.value);
          continue;
        }

        failures.push(result.value);
      }
    }

    if (!hasAtLeastOneFile) {
      return reply.status(400).send({
        code: "INVALID_REQUEST",
        message: "At least one file is required"
      });
    }

    if (failures.length > 0) {
      return reply.status(422).send({
        code: "UPLOAD_VALIDATION_FAILED",
        message: "One or more files failed validation or preprocessing",
        uploads: successes,
        skipped,
        errors: failures
      });
    }

    return reply.status(201).send({ uploads: successes, skipped });
  });

  app.get<{ Querystring: { limit?: string } }>("/api/uploads", async (request) => {
    const parsedLimit = Number(request.query.limit ?? DEFAULT_LIST_LIMIT);
    const limit = Number.isInteger(parsedLimit) && parsedLimit > 0 ? parsedLimit : DEFAULT_LIST_LIMIT;

    return {
      uploads: listUploads(getDatabase(), limit)
    };
  });

  app.get<{ Params: { certificateId: string } }>("/api/uploads/:certificateId/thumbnail", async (request, reply) => {
    const certificate = getDatabase()
      .prepare(
        `
        SELECT id,
               original_path,
               processed_path
        FROM certificates
        WHERE id = ?
        LIMIT 1
        `
      )
      .get(request.params.certificateId) as
      | {
          id: string;
          original_path: string;
          processed_path: string | null;
        }
      | undefined;
    if (!certificate) {
      return reply.status(404).send({
        code: "CERTIFICATE_NOT_FOUND",
        message: `Certificate not found: ${request.params.certificateId}`
      });
    }

    const relativePath = certificate.processed_path ?? certificate.original_path;
    if (!relativePath) {
      return reply.status(404).send({
        code: "THUMBNAIL_NOT_AVAILABLE",
        message: "Thumbnail path is empty"
      });
    }

    const absolutePath = toStorageAbsolutePath(relativePath);
    try {
      await access(absolutePath);
      const imageBuffer = await readFile(absolutePath);
      const extension = path.extname(absolutePath).toLowerCase();
      const contentType =
        extension === ".jpg" || extension === ".jpeg"
          ? "image/jpeg"
          : extension === ".png"
            ? "image/png"
            : extension === ".webp"
              ? "image/webp"
              : "application/octet-stream";
      return reply.type(contentType).send(imageBuffer);
    } catch {
      return reply.status(404).send({
        code: "THUMBNAIL_NOT_FOUND",
        message: "Thumbnail file not found"
      });
    }
  });

  app.get<{ Params: { certificateId: string } }>("/api/uploads/:certificateId/failure", async (request, reply) => {
    const row = getDatabase()
      .prepare(
        `
        SELECT c.id,
               c.status,
               ra.error_message,
               ra.created_at
        FROM certificates c
        LEFT JOIN recognition_attempts ra
          ON ra.id = c.current_attempt_id
        WHERE c.id = ?
        LIMIT 1
        `
      )
      .get(request.params.certificateId) as
      | {
          id: string;
          status: string;
          error_message: string | null;
          created_at: string | null;
        }
      | undefined;

    if (!row) {
      return reply.status(404).send({
        code: "CERTIFICATE_NOT_FOUND",
        message: `Certificate not found: ${request.params.certificateId}`
      });
    }

    const reason = row.error_message ?? "上传或预处理失败，请检查文件格式与清晰度";
    return reply.send({
      certificateId: row.id,
      status: row.status,
      hasFailure: row.status === "failed",
      reason,
      source: row.error_message ? "recognition_attempt" : "upload_or_preprocess",
      occurredAt: row.created_at
    });
  });
};
