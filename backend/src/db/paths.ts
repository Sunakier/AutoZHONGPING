import path from "node:path";

export const PROJECT_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
export const STORAGE_ROOT = path.join(PROJECT_ROOT, "storage");
export const DB_PATH = path.join(STORAGE_ROOT, "app.db");
