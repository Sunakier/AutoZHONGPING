import { DatabaseSync } from "node:sqlite";
import { DB_PATH } from "./paths.js";

let database: DatabaseSync | null = null;

export const getDatabase = (): DatabaseSync => {
  if (database) {
    return database;
  }

  database = new DatabaseSync(DB_PATH);
  database.exec("PRAGMA foreign_keys = ON;");
  database.exec("PRAGMA journal_mode = WAL;");
  database.exec("PRAGMA busy_timeout = 5000;");
  return database;
};
