import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  MappingStatus,
  StudentSnapshot
} from "../certificates/repository.js";
import { PROJECT_ROOT } from "../../db/paths.js";

type StudentMappingRow = {
  name: string;
  user: string;
  className: string;
  normalizedName: string;
};

const CSV_PATH = path.join(PROJECT_ROOT, "姓名_账号_班级映射表.csv");
const EXPECTED_HEADER = "name,user,class";

let cachedRows: StudentMappingRow[] | null = null;
let cachedStudentNamesPromptSuffix: string | null = null;

export const normalizeStudentName = (name: string): string => {
  return name
    .replace(/\u3000/g, " ")
    .replace(/[\t\n\r ]+/g, " ")
    .trim();
};

const parseCsvLine = (line: string): [string, string, string] => {
  const segments = line.split(",");
  if (segments.length !== 3) {
    throw new Error(`Invalid mapping row: ${line}`);
  }

  return [segments[0] ?? "", segments[1] ?? "", segments[2] ?? ""];
};

const loadRows = async (): Promise<StudentMappingRow[]> => {
  if (cachedRows) {
    return cachedRows;
  }

  const raw = await readFile(CSV_PATH, "utf8");
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const header = (lines[0] ?? "").replace(/^\uFEFF/, "").trim();
  if (header !== EXPECTED_HEADER) {
    throw new Error(`CSV header must be '${EXPECTED_HEADER}'`);
  }

  const rows: StudentMappingRow[] = [];
  for (const line of lines.slice(1)) {
    const [name, user, className] = parseCsvLine(line);
    rows.push({
      name,
      user,
      className,
      normalizedName: normalizeStudentName(name)
    });
  }

  cachedRows = rows;
  return rows;
};

export const exactMatchStudent = async (
  recognizedName: string
): Promise<{ mappingStatus: MappingStatus; studentSnapshot: StudentSnapshot | null }> => {
  const normalizedName = normalizeStudentName(recognizedName);
  const rows = await loadRows();
  const matchedRows = rows.filter((row) => row.normalizedName === normalizedName);

  if (matchedRows.length === 1) {
    const matched = matchedRows[0];
    return {
      mappingStatus: "matched",
      studentSnapshot: {
        name: matched.name,
        user: matched.user,
        className: matched.className
      }
    };
  }

  if (matchedRows.length > 1) {
    return {
      mappingStatus: "ambiguous",
      studentSnapshot: null
    };
  }

  return {
    mappingStatus: "unmatched",
    studentSnapshot: null
  };
};

export const getStudentNamesPromptSuffix = async (): Promise<string> => {
  if (cachedStudentNamesPromptSuffix !== null) {
    return cachedStudentNamesPromptSuffix;
  }

  const rows = await loadRows();
  const uniqueNames: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const name = row.name.trim();
    if (!name || seen.has(name)) {
      continue;
    }
    seen.add(name);
    uniqueNames.push(name);
  }

  cachedStudentNamesPromptSuffix = [
    "",
    "【姓名候选名单（来自 姓名_账号_班级映射表.csv）】",
    "- 识别 recognizedName 时请优先匹配下列姓名，尽量输出名单中的精确姓名。",
    "- 若图片姓名确实不在名单中，再按图片原文输出。",
    `- 候选总数：${uniqueNames.length}`,
    `- 候选姓名：${uniqueNames.join("、")}`
  ].join("\n");

  return cachedStudentNamesPromptSuffix;
};
