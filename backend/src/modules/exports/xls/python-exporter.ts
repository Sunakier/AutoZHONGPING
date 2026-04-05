import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PROJECT_ROOT } from "../../../db/paths.js";

const PYTHON_EXPORT_SCRIPT = path.join(PROJECT_ROOT, "scripts", "export_template_xls.py");

const runUvPython = (args: string[]): Promise<void> => {
  return new Promise((resolve, reject) => {
    const child = spawn("uv", args, {
      cwd: PROJECT_ROOT,
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", (error) => {
      reject(error);
    });

    child.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(new Error(stderr.trim() || `uv python exporter exited with code ${code ?? -1}`));
    });
  });
};

export const exportXlsByPythonTemplate = async (
  input: {
    templatePath: string;
    outputPath: string;
    rows: string[][];
  }
): Promise<void> => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "awards-export-py-"));
  const rowsJsonPath = path.join(tempDir, `${randomUUID()}.json`);

  try {
    await writeFile(rowsJsonPath, JSON.stringify(input.rows), { encoding: "utf-8", flag: "wx" });

    await runUvPython([
      "run",
      "--with",
      "xlrd",
      "--with",
      "xlwt",
      "--with",
      "xlutils",
      "python",
      PYTHON_EXPORT_SCRIPT,
      "--template",
      input.templatePath,
      "--output",
      input.outputPath,
      "--rows",
      rowsJsonPath
    ]);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
};
