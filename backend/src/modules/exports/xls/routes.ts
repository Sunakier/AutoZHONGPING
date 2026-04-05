import { randomUUID, createHash } from "node:crypto";
import { access, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { FastifyInstance } from "fastify";
import { getDatabase } from "../../../db/connection.js";
import { PROJECT_ROOT, STORAGE_ROOT } from "../../../db/paths.js";
import {
  createExportBatch,
  getExportBatchById,
  listExportableCertificates
} from "./repository.js";
import { exportXlsByPythonTemplate } from "./python-exporter.js";

const TEMPLATE_PATH = path.join(PROJECT_ROOT, "导出模板.xls");
const EXPORT_XLS_DIRECTORY = path.join(STORAGE_ROOT, "exports", "xls");
const toAbsoluteStoragePath = (relativePath: string): string => {
  return path.join(STORAGE_ROOT, ...relativePath.split("/"));
};

export const registerExportXlsRoutes = (app: FastifyInstance): void => {
  app.post<{ Body: { certificateIds?: string[] } }>("/api/exports/xls", async (request, reply) => {
    const database = getDatabase();
    const requestedIds = Array.isArray(request.body?.certificateIds)
      ? request.body.certificateIds.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      : undefined;
    const certificates = listExportableCertificates(database, requestedIds);

    if (requestedIds && requestedIds.length > 0 && certificates.length === 0) {
      return reply.status(400).send({
        code: "EXPORT_SCOPE_EMPTY",
        message: "No exportable certificates found in selected scope"
      });
    }

    if (requestedIds && requestedIds.length > 0) {
      const exportedSet = new Set(certificates.map((item) => item.id));
      const missing = requestedIds.filter((id) => !exportedSet.has(id));
      if (missing.length > 0) {
        return reply.status(400).send({
          code: "EXPORT_SCOPE_INVALID",
          message: `Some selected certificates are not exportable: ${missing.join(",")}`
        });
      }
    }

    const exportBatchId = randomUUID();
    const exportRelativePath = `exports/xls/${exportBatchId}.xls`;
    const exportAbsolutePath = toAbsoluteStoragePath(exportRelativePath);

    await mkdir(EXPORT_XLS_DIRECTORY, { recursive: true });

    const rowMatrix = certificates.map((certificate) => [
      certificate.studentName,
      certificate.studentUser,
      certificate.studentClass,
      certificate.awardName,
      certificate.awardDateText,
      certificate.regionLevel,
      certificate.awardLevel,
      certificate.awardingOrg,
      certificate.recordContent
    ]);

    try {
      await exportXlsByPythonTemplate({
        templatePath: TEMPLATE_PATH,
        outputPath: exportAbsolutePath,
        rows: rowMatrix
      });
    } catch (error) {
      return reply.status(500).send({
        code: "EXPORT_TEMPLATE_INVALID",
        message: error instanceof Error ? error.message : "Python template export failed"
      });
    }

    const fileBuffer = await readFile(exportAbsolutePath);
    const fileHash = createHash("sha256").update(fileBuffer).digest("hex");
    const generatedAt = new Date().toISOString();

    const exportBatch = createExportBatch(database, {
      id: exportBatchId,
      filePath: exportRelativePath,
      certificateIds: certificates.map((certificate) => certificate.id),
      rowCount: certificates.length,
      fileHash,
      generatedAt
    });

    return reply.status(201).send({
      exportBatchId: exportBatch.id,
      downloadPath: `/api/exports/xls/${exportBatch.id}`,
      filePath: exportBatch.filePath,
      rowCount: exportBatch.rowCount,
      fileHash: exportBatch.fileHash,
      generatedAt: exportBatch.generatedAt
    });
  });

  app.get<{ Params: { exportBatchId: string } }>("/api/exports/xls/:exportBatchId", async (request, reply) => {
    const exportBatch = getExportBatchById(getDatabase(), request.params.exportBatchId);
    if (!exportBatch) {
      return reply.status(404).send({
        code: "EXPORT_BATCH_NOT_FOUND",
        message: `Export batch not found: ${request.params.exportBatchId}`
      });
    }

    const absolutePath = toAbsoluteStoragePath(exportBatch.filePath);
    try {
      await access(absolutePath);
    } catch {
      return reply.status(404).send({
        code: "EXPORT_FILE_NOT_FOUND",
        message: `Export file missing for batch: ${request.params.exportBatchId}`
      });
    }

    const fileBuffer = await readFile(absolutePath);
    return reply
      .header("content-type", "application/vnd.ms-excel")
      .header("content-disposition", `attachment; filename=export-${exportBatch.id}.xls`)
      .send(fileBuffer);
  });
};
