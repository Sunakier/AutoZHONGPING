import { constants } from "node:fs";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { defaultLlmSettings } from "./config.js";
import { PROJECT_ROOT, STORAGE_ROOT } from "./db/paths.js";

const TEMPLATE_PATH = path.join(PROJECT_ROOT, "导出模板.xls");
const CSV_PATH = path.join(PROJECT_ROOT, "姓名_账号_班级映射表.csv");
const STORAGE_LAYOUT = [
  "originals",
  "processed",
  path.join("exports", "xls"),
  path.join("exports", "zip"),
  "tmp"
];

const EXPECTED_CSV_HEADER = "name,user,class";

const ensureTemplateExists = async (): Promise<void> => {
  try {
    await access(TEMPLATE_PATH, constants.F_OK);
  } catch {
    throw new Error(
      "Startup self-check failed: required template file is missing at ./导出模板.xls"
    );
  }
};

const ensureCsvHeader = async (): Promise<void> => {
  let csvRaw: string;

  try {
    csvRaw = await readFile(CSV_PATH, "utf8");
  } catch {
    throw new Error(
      "Startup self-check failed: required CSV file is missing at ./姓名_账号_班级映射表.csv"
    );
  }

  const [firstLine = ""] = csvRaw.split(/\r?\n/);
  const normalizedHeader = firstLine.replace(/^\uFEFF/, "").trim();
  if (normalizedHeader !== EXPECTED_CSV_HEADER) {
    throw new Error(
      `Startup self-check failed: CSV header must be '${EXPECTED_CSV_HEADER}'`
    );
  }
};

const ensureStorageWritable = async (): Promise<void> => {
  try {
    await mkdir(STORAGE_ROOT, { recursive: true });
    const probeFile = path.join(STORAGE_ROOT, ".startup-write-probe");
    await writeFile(probeFile, `${Date.now()}`, "utf8");
    await rm(probeFile, { force: true });
  } catch {
    throw new Error(
      "Startup self-check failed: storage directory is not writable at ./storage"
    );
  }
};

const ensureStorageLayout = async (): Promise<void> => {
  await Promise.all(
    STORAGE_LAYOUT.map((directory) =>
      mkdir(path.join(STORAGE_ROOT, directory), { recursive: true })
    )
  );
};

const ensureDefaultLlmPlaceholder = (): void => {
  const { baseUrl, apiKey, model } = defaultLlmSettings;
  if (!baseUrl || !apiKey || !model) {
    throw new Error(
      "Startup self-check failed: default LLM settings placeholder is missing (baseUrl/apiKey/model required)"
    );
  }
};

export const runStartupSelfCheck = async (): Promise<void> => {
  await ensureTemplateExists();
  await ensureCsvHeader();
  await ensureStorageWritable();
  await ensureStorageLayout();
  ensureDefaultLlmPlaceholder();
};
