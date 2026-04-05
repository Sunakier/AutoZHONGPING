import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { access, copyFile, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FastifyInstance } from "fastify";
import yazl from "yazl";
import XLSX from "xlsx";
import { getDatabase } from "../../../db/connection.js";
import { PROJECT_ROOT, STORAGE_ROOT } from "../../../db/paths.js";
import {
  getExportBatchById,
  listExportableCertificates,
  listOriginalImagesForExportBatch,
  updateExportBatchZipMetadata
} from "../xls/repository.js";
import { exportXlsByPythonTemplate } from "../xls/python-exporter.js";

const ZIP_EXPORT_DIRECTORY = path.join(STORAGE_ROOT, "exports", "zip");
const TEMPLATE_PATH = path.join(PROJECT_ROOT, "导出模板.xls");
const EXPORT_CATEGORIES = ["身心健康", "思想品德", "学业成就", "艺术素养"] as const;
const CATEGORY_XLS_MAX_ROWS = 99;
type ExportCategory = (typeof EXPORT_CATEGORIES)[number];

type ZipEntrySource = {
  entryName: string;
  content: Buffer;
};

const sortByLocale = (left: string, right: string): number => {
  return left.localeCompare(right, "zh-CN");
};

const chunkArray = <T>(items: T[], chunkSize: number): T[][] => {
  if (items.length === 0) {
    return [[]];
  }

  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += chunkSize) {
    chunks.push(items.slice(start, start + chunkSize));
  }
  return chunks;
};

const isExportCategory = (value: string): value is ExportCategory => {
  return (EXPORT_CATEGORIES as readonly string[]).includes(value);
};

const resolveExportCategory = (value: string | null | undefined): ExportCategory => {
  if (value && isExportCategory(value)) {
    return value;
  }

  return "学业成就";
};

const resolveStorageAbsolutePath = (relativePath: string): string => {
  const normalized = path.posix
    .normalize(String(relativePath).replace(/\\/g, "/"))
    .replace(/^\/+/, "");
  const absolutePath = path.resolve(STORAGE_ROOT, ...normalized.split("/"));
  const rootPath = path.resolve(STORAGE_ROOT);

  if (absolutePath !== rootPath && !absolutePath.startsWith(`${rootPath}${path.sep}`)) {
    throw new Error(`Unsafe storage path: ${relativePath}`);
  }

  return absolutePath;
};

const sanitizeFlatEntryName = (rawName: string, fallbackName: string): string => {
  const normalized = String(rawName).replace(/\\/g, "/");
  const baseName = path.posix.basename(normalized);
  const withoutControlChars = Array.from(baseName)
    .map((character) => (character.charCodeAt(0) < 32 ? "_" : character))
    .join("");
  const sanitized = withoutControlChars
    .replace(/[<>:"/\\|?*]/g, "_")
    .replace(/^\.+/, "")
    .trim();

  if (!sanitized || sanitized === "." || sanitized === "..") {
    return fallbackName;
  }

  return sanitized;
};

const normalizeDisplayPart = (value: string | null | undefined): string => {
  if (!value) {
    return "";
  }

  return value.trim().replace(/\s+/g, " ");
};

const extractAwardYear = (awardDateText: string | null | undefined): string => {
  const text = normalizeDisplayPart(awardDateText);
  const match = text.match(/(\d{4})/);
  return match?.[1] ?? "未知年份";
};

const buildSemanticImageName = (
  input: {
    studentName: string | null;
    recognizedName: string | null;
    awardName: string | null;
    awardDateText: string | null;
  },
  sourceExtension: string,
  fallbackIndex: number
): string => {
  const year = extractAwardYear(input.awardDateText);
  const name =
    normalizeDisplayPart(input.studentName) ||
    normalizeDisplayPart(input.recognizedName) ||
    `未知姓名${fallbackIndex}`;
  const awardName = normalizeDisplayPart(input.awardName) || "未知奖状";
  return `${year}+${name}+${awardName}${sourceExtension}`;
};

const ensureFlatNameUniqueness = (
  usedNames: Set<string>,
  requestedName: string,
  fallbackPrefix: string,
  extension: string
): string => {
  const parsed = path.posix.parse(requestedName);
  const baseExtension = parsed.ext || extension;
  const baseName = parsed.name || fallbackPrefix;
  let candidate = `${baseName}${baseExtension}`;
  let suffix = 1;

  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${baseName}-${suffix}${baseExtension}`;
    suffix += 1;
  }

  usedNames.add(candidate.toLowerCase());
  return candidate;
};

const buildCategoryXlsBuffer = async (
  records: Array<{
    studentName: string;
    studentUser: string;
    studentClass: string;
    awardName: string;
    awardDateText: string;
    regionLevel: string;
    awardLevel: string;
    awardingOrg: string;
    recordContent: string;
  }>
): Promise<Buffer> => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "award-export-template-"));
  const tempTemplatePath = path.join(tempDir, `category-${randomUUID()}.xls`);

  try {
    await copyFile(TEMPLATE_PATH, tempTemplatePath);

    const rowMatrix = records.map((certificate) => [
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
    await exportXlsByPythonTemplate({
      templatePath: TEMPLATE_PATH,
      outputPath: tempTemplatePath,
      rows: rowMatrix
    });

    return await readFile(tempTemplatePath);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
};

const buildSummaryWorkbookBuffer = (
  records: Array<{
    studentName: string;
    studentUser: string;
    studentClass: string;
    awardName: string;
    awardDateText: string;
    regionLevel: string;
    awardLevel: string;
    awardCategory: string;
    awardingOrg: string;
    recordContent: string;
  }>
): Buffer => {
  const workbook = XLSX.utils.book_new();

  const countMap = new Map<string, number>();
  for (const record of records) {
    const name = record.studentName.trim();
    if (!name) {
      continue;
    }
    countMap.set(name, (countMap.get(name) ?? 0) + 1);
  }

  const summaryRows = [...countMap.entries()]
    .sort((a, b) => sortByLocale(a[0], b[0]))
    .map(([name, count]) => [name, count]);

  const summarySheet = XLSX.utils.aoa_to_sheet([
    ["姓名", "奖状数量"],
    ...summaryRows
  ]);
  XLSX.utils.book_append_sheet(workbook, summarySheet, "全员统计");

  const detailRows = records
    .map((record) => {
      const name = record.studentName.trim();
      const year = extractAwardYear(record.awardDateText);
      return {
        name,
        year,
        awardName: record.awardName,
        awardCategory: record.awardCategory,
        awardLevel: record.awardLevel,
        regionLevel: record.regionLevel,
        awardingOrg: record.awardingOrg,
        studentClass: record.studentClass,
        studentUser: record.studentUser,
        awardDateText: record.awardDateText,
        recordContent: record.recordContent
      };
    })
    .sort((a, b) => {
      const byName = sortByLocale(a.name, b.name);
      if (byName !== 0) {
        return byName;
      }
      const byYear = sortByLocale(a.year, b.year);
      if (byYear !== 0) {
        return byYear;
      }
      return sortByLocale(a.awardName, b.awardName);
    })
    .map((item) => [
      item.name,
      item.year,
      item.awardName,
      item.awardCategory,
      item.awardLevel,
      item.regionLevel,
      item.awardingOrg,
      item.studentClass,
      item.studentUser,
      item.awardDateText,
      item.recordContent
    ]);

  const detailSheet = XLSX.utils.aoa_to_sheet([
    [
      "姓名",
      "年份",
      "奖状名称",
      "奖状类别",
      "获奖级别",
      "地域级别",
      "颁奖单位",
      "班级",
      "账号",
      "获奖时间",
      "内容"
    ],
    ...detailRows
  ]);
  XLSX.utils.book_append_sheet(workbook, detailSheet, "奖状明细");

  const output = XLSX.write(workbook, {
    type: "buffer",
    bookType: "xlsx",
    bookSST: false
  });

  return Buffer.isBuffer(output) ? output : Buffer.from(output as Uint8Array);
};

const writeZipArchive = async (zipPath: string, entries: ZipEntrySource[]): Promise<void> => {
  const temporaryPath = `${zipPath}.tmp-${randomUUID()}`;
  const zipFile = new yazl.ZipFile();

  try {
    await new Promise<void>((resolve, reject) => {
      const output = createWriteStream(temporaryPath, { flags: "wx" });

      output.on("close", resolve);
      output.on("error", reject);
      zipFile.outputStream.on("error", reject);

      zipFile.outputStream.pipe(output);

      for (const entry of entries) {
        zipFile.addBuffer(entry.content, entry.entryName, { mtime: new Date(0) });
      }

      zipFile.end();
    });

    await rm(zipPath, { force: true });
    await rename(temporaryPath, zipPath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
};

export const registerExportZipRoutes = (app: FastifyInstance): void => {
  app.post<{ Body: { exportBatchId?: string; imageSource?: "original" | "normalized"; includeSummaryXlsx?: boolean } }>("/api/exports/zip", async (request, reply) => {
    const exportBatchId = request.body?.exportBatchId?.trim();
    const imageSource = request.body?.imageSource === "normalized" ? "normalized" : "original";
    const includeSummaryXlsx = request.body?.includeSummaryXlsx === true;
    if (!exportBatchId) {
      return reply.status(400).send({
        code: "INVALID_REQUEST",
        message: "exportBatchId is required"
      });
    }

    const database = getDatabase();
    const exportBatch = getExportBatchById(database, exportBatchId);
    if (!exportBatch) {
      return reply.status(404).send({
        code: "EXPORT_BATCH_NOT_FOUND",
        message: `Export batch not found: ${exportBatchId}`
      });
    }

    const zipRelativePath = `exports/zip/${exportBatch.id}-${imageSource}${includeSummaryXlsx ? "-summary" : ""}.zip`;
    const zipAbsolutePath = resolveStorageAbsolutePath(zipRelativePath);

    if (
      exportBatch.zipFilePath === zipRelativePath &&
      exportBatch.zipFileHash &&
      exportBatch.zipEntryCount !== null
    ) {
      const existingAbsolutePath = resolveStorageAbsolutePath(exportBatch.zipFilePath);
      try {
        await access(existingAbsolutePath);
        return reply.status(200).send({
          exportBatchId: exportBatch.id,
          downloadPath: `/api/exports/zip/${exportBatch.id}`,
          filePath: exportBatch.zipFilePath,
          entryCount: exportBatch.zipEntryCount,
          fileHash: exportBatch.zipFileHash,
          generatedAt: exportBatch.zipGeneratedAt,
          imageSource,
          includeSummaryXlsx,
          reused: true
        });
      } catch {
      }
    }

    const xlsAbsolutePath = resolveStorageAbsolutePath(exportBatch.filePath);
    try {
      await access(xlsAbsolutePath);
    } catch {
      return reply.status(404).send({
        code: "EXPORT_FILE_NOT_FOUND",
        message: `Export XLS file missing for batch: ${exportBatch.id}`
      });
    }

    const originalImages = listOriginalImagesForExportBatch(database, exportBatch.certificateIds);
    if (originalImages.length !== exportBatch.certificateIds.length) {
      return reply.status(409).send({
        code: "EXPORT_BATCH_SOURCE_MISMATCH",
        message: `Export batch certificate source mismatch for batch: ${exportBatch.id}`
      });
    }

    const exportableCertificates = listExportableCertificates(database).filter((certificate) =>
      exportBatch.certificateIds.includes(certificate.id)
    );
    const certificateMap = new Map(exportableCertificates.map((item) => [item.id, item]));
    const categorySheets = {
      身心健康: [] as typeof exportableCertificates,
      思想品德: [] as typeof exportableCertificates,
      学业成就: [] as typeof exportableCertificates,
      艺术素养: [] as typeof exportableCertificates
    };

    for (const certificateId of exportBatch.certificateIds) {
      const certificate = certificateMap.get(certificateId);
      if (!certificate) {
        continue;
      }
      const category = resolveExportCategory(certificate.awardCategory);
      categorySheets[category].push(certificate);
    }

    const usedEntryNames = new Set<string>();
    const zipEntries: ZipEntrySource[] = [];

    for (const category of EXPORT_CATEGORIES) {
      const categoryChunks = chunkArray(categorySheets[category], CATEGORY_XLS_MAX_ROWS);
      const xlsNames = new Set<string>();
      for (let chunkIndex = 0; chunkIndex < categoryChunks.length; chunkIndex += 1) {
        const chunkRecords = categoryChunks[chunkIndex] ?? [];
        const xlsBuffer = await buildCategoryXlsBuffer(chunkRecords);
        const fileIndex = chunkIndex + 1;
        const requestedName =
          categoryChunks.length > 1 ? `${category}_${fileIndex}.xls` : `${category}.xls`;
        const xlsFileName = ensureFlatNameUniqueness(
          xlsNames,
          requestedName,
          `${category}_${fileIndex}`,
          ".xls"
        );

        const scopedEntryName = xlsFileName;
        usedEntryNames.add(scopedEntryName.toLowerCase());
        zipEntries.push({
          entryName: scopedEntryName,
          content: xlsBuffer
        });
      }
    }

    if (includeSummaryXlsx) {
      const summaryBuffer = buildSummaryWorkbookBuffer(exportableCertificates);
      const summaryEntryName = ensureFlatNameUniqueness(
        usedEntryNames,
        "奖状统计总览.xlsx",
        "summary",
        ".xlsx"
      );
      zipEntries.push({
        entryName: summaryEntryName,
        content: summaryBuffer
      });
    }

    const imageFileNamesByCategory = new Map<ExportCategory, Set<string>>();
    for (const category of EXPORT_CATEGORIES) {
      imageFileNamesByCategory.set(category, new Set<string>());
    }

    for (let index = 0; index < originalImages.length; index += 1) {
      const originalImage = originalImages[index];
      if (imageSource === "normalized" && !originalImage.processedPath) {
        return reply.status(409).send({
          code: "EXPORT_NORMALIZED_IMAGE_MISSING",
          message: `Normalized image missing for certificate: ${originalImage.certificateId}`
        });
      }

      const selectedRelativePath = imageSource === "normalized" ? originalImage.processedPath! : originalImage.originalPath;
      const sourceAbsolutePath = resolveStorageAbsolutePath(selectedRelativePath);

      let sourceBuffer: Buffer;
      try {
        sourceBuffer = await readFile(sourceAbsolutePath);
      } catch {
        return reply.status(409).send({
          code: "EXPORT_SOURCE_IMAGE_MISSING",
          message: `${imageSource === "normalized" ? "Normalized" : "Original"} image missing for certificate: ${originalImage.certificateId}`
        });
      }

      const sourceExtension =
        path.extname(selectedRelativePath) ||
        path.extname(originalImage.originalFilename ?? "") ||
        (imageSource === "normalized" ? ".jpg" : ".bin");
      const rawFileName = buildSemanticImageName(
        {
          studentName: originalImage.studentName,
          recognizedName: originalImage.recognizedName,
          awardName: originalImage.awardName,
          awardDateText: originalImage.awardDateText
        },
        sourceExtension,
        index + 1
      );
      const sanitizedName = sanitizeFlatEntryName(
        rawFileName,
        `original-${index + 1}${sourceExtension}`
      );
      const category = resolveExportCategory(originalImage.awardCategory);
      const scopedUsedNames = imageFileNamesByCategory.get(category) ?? new Set<string>();
      const uniqueEntryName = ensureFlatNameUniqueness(
        scopedUsedNames,
        sanitizedName,
        `original-${index + 1}`,
        sourceExtension
      );

      const scopedEntryName = `${category}/${uniqueEntryName}`;
      if (usedEntryNames.has(scopedEntryName.toLowerCase())) {
        return reply.status(409).send({
          code: "EXPORT_ZIP_ENTRY_DUPLICATED",
          message: `Duplicated zip entry generated: ${scopedEntryName}`
        });
      }
      usedEntryNames.add(scopedEntryName.toLowerCase());

      zipEntries.push({
        entryName: scopedEntryName,
        content: sourceBuffer
      });
    }

    await mkdir(ZIP_EXPORT_DIRECTORY, { recursive: true });

    try {
      await writeZipArchive(zipAbsolutePath, zipEntries);
    } catch {
      return reply.status(500).send({
        code: "EXPORT_ZIP_BUILD_FAILED",
        message: `Failed to build zip archive for batch: ${exportBatch.id}`
      });
    }

    const zipBuffer = await readFile(zipAbsolutePath);
    const zipFileHash = createHash("sha256").update(zipBuffer).digest("hex");
    const generatedAt = new Date().toISOString();
    const rebuildReason = exportBatch.zipFilePath ? "zip_file_missing_rebuilt" : null;

    updateExportBatchZipMetadata(database, {
      exportBatchId: exportBatch.id,
      zipFilePath: zipRelativePath,
      zipFileHash,
      zipEntryCount: zipEntries.length,
      zipGeneratedAt: generatedAt,
      zipLastRebuildReason: rebuildReason
    });

    return reply.status(201).send({
      exportBatchId: exportBatch.id,
      downloadPath: `/api/exports/zip/${exportBatch.id}`,
      filePath: zipRelativePath,
      entryCount: zipEntries.length,
      fileHash: zipFileHash,
      generatedAt,
      imageSource,
      includeSummaryXlsx,
      reused: false,
      rebuildReason
    });
  });

  app.get<{ Params: { exportBatchId: string } }>("/api/exports/zip/:exportBatchId", async (request, reply) => {
    const exportBatch = getExportBatchById(getDatabase(), request.params.exportBatchId);
    if (!exportBatch || !exportBatch.zipFilePath) {
      return reply.status(404).send({
        code: "EXPORT_ZIP_NOT_FOUND",
        message: `Export zip not found for batch: ${request.params.exportBatchId}`
      });
    }

    const absolutePath = resolveStorageAbsolutePath(exportBatch.zipFilePath);
    try {
      await access(absolutePath);
    } catch {
      return reply.status(404).send({
        code: "EXPORT_ZIP_FILE_NOT_FOUND",
        message: `Export zip file missing for batch: ${request.params.exportBatchId}`
      });
    }

    const zipBuffer = await readFile(absolutePath);
    return reply
      .header("content-type", "application/zip")
      .header("content-disposition", `attachment; filename=export-${exportBatch.id}.zip`)
      .send(zipBuffer);
  });
};
