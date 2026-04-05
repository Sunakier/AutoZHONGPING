import { mkdir } from "node:fs/promises";
import path from "node:path";
import { getDatabase } from "./connection.js";
import { applyMigrations } from "./migrations.js";
import { STORAGE_ROOT } from "./paths.js";

const STORAGE_DIRECTORIES = [
  "originals",
  "processed",
  path.join("exports", "xls"),
  path.join("exports", "zip"),
  "tmp"
];

export const initializeDatabase = async (): Promise<void> => {
  await Promise.all(
    STORAGE_DIRECTORIES.map((directory) =>
      mkdir(path.join(STORAGE_ROOT, directory), { recursive: true })
    )
  );

  const database = getDatabase();
  applyMigrations(database);
};
