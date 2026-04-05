import { DatabaseSync } from "node:sqlite";

const createMigrationTableSql = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  applied_at TEXT NOT NULL
);
`;

type Migration = {
  version: number;
  name: string;
  sql: string;
};

const migrations: Migration[] = [
  {
    version: 1,
    name: "init_core_tables",
    sql: `
CREATE TABLE IF NOT EXISTS certificates (
  id TEXT PRIMARY KEY,
  original_path TEXT NOT NULL,
  processed_path TEXT,
  file_hash TEXT NOT NULL,
  recognized_name TEXT,
  award_name TEXT,
  award_date_text TEXT,
  award_date_precision TEXT CHECK (award_date_precision IN ('month', 'day') OR award_date_precision IS NULL),
  awarding_org TEXT,
  region_level TEXT,
  award_level TEXT,
  record_content TEXT,
  student_name TEXT,
  student_user TEXT,
  student_class TEXT,
  status TEXT NOT NULL,
  is_deleted INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1)),
  deleted_at TEXT,
  current_attempt_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_certificates_status ON certificates(status);
CREATE INDEX IF NOT EXISTS idx_certificates_created_at ON certificates(created_at DESC);

CREATE TABLE IF NOT EXISTS recognition_attempts (
  id TEXT PRIMARY KEY,
  certificate_id TEXT NOT NULL,
  attempt_no INTEGER NOT NULL,
  base_url TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  preprocess_version TEXT NOT NULL,
  raw_response TEXT,
  parsed_result TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (certificate_id) REFERENCES certificates(id),
  UNIQUE (certificate_id, attempt_no)
);

CREATE INDEX IF NOT EXISTS idx_recognition_attempts_certificate_id ON recognition_attempts(certificate_id);

CREATE TABLE IF NOT EXISTS export_batches (
  id TEXT PRIMARY KEY,
  file_path TEXT NOT NULL,
  certificate_ids_json TEXT NOT NULL,
  row_count INTEGER NOT NULL DEFAULT 0,
  file_hash TEXT,
  created_at TEXT NOT NULL
);
`
  },
  {
    version: 2,
    name: "add_original_filename_to_certificates",
    sql: `
ALTER TABLE certificates ADD COLUMN original_filename TEXT;
`
  },
  {
    version: 3,
    name: "add_mapping_status_to_certificates",
    sql: `
ALTER TABLE certificates ADD COLUMN mapping_status TEXT CHECK (mapping_status IN ('matched', 'unmatched', 'ambiguous') OR mapping_status IS NULL);
`
  },
  {
    version: 4,
    name: "add_llm_settings_and_recognition_jobs",
    sql: `
CREATE TABLE IF NOT EXISTS llm_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  base_url TEXT NOT NULL,
  api_key TEXT NOT NULL,
  model TEXT NOT NULL,
  rpm_limit INTEGER NOT NULL CHECK (rpm_limit > 0),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recognition_jobs (
  id TEXT PRIMARY KEY,
  certificate_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  attempt_no INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'retry_scheduled', 'succeeded', 'failed')),
  execution_attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL,
  next_run_at TEXT NOT NULL,
  last_error TEXT,
  last_http_status INTEGER,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (certificate_id) REFERENCES certificates(id),
  FOREIGN KEY (attempt_id) REFERENCES recognition_attempts(id)
);

CREATE INDEX IF NOT EXISTS idx_recognition_jobs_status_next_run ON recognition_jobs(status, next_run_at);
CREATE INDEX IF NOT EXISTS idx_recognition_jobs_certificate_active ON recognition_jobs(certificate_id, status);

INSERT INTO llm_settings(id, base_url, api_key, model, rpm_limit, updated_at)
SELECT 1, 'https://api.example.com/v1', '__REPLACE_WITH_API_KEY__', '__REPLACE_WITH_MODEL__', 60, CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM llm_settings WHERE id = 1);
`
  },
  {
    version: 5,
    name: "add_zip_metadata_to_export_batches",
    sql: `
ALTER TABLE export_batches ADD COLUMN zip_file_path TEXT;
ALTER TABLE export_batches ADD COLUMN zip_file_hash TEXT;
ALTER TABLE export_batches ADD COLUMN zip_entry_count INTEGER;
ALTER TABLE export_batches ADD COLUMN zip_generated_at TEXT;
ALTER TABLE export_batches ADD COLUMN zip_last_rebuild_reason TEXT;
`
  },
  {
    version: 6,
    name: "add_api_key_snapshot_to_recognition_attempts",
    sql: `
ALTER TABLE recognition_attempts ADD COLUMN api_key_snapshot TEXT;

UPDATE recognition_attempts
SET api_key_snapshot = (
  SELECT api_key
  FROM llm_settings
  WHERE id = 1
)
WHERE api_key_snapshot IS NULL;

CREATE INDEX IF NOT EXISTS idx_recognition_attempts_api_key_snapshot
  ON recognition_attempts(api_key_snapshot);
`
  },
  {
    version: 7,
    name: "add_award_category_to_certificates",
    sql: `
ALTER TABLE certificates
ADD COLUMN award_category TEXT CHECK (
  award_category IN ('身心健康', '思想品德', '学业成就', '艺术素养')
  OR award_category IS NULL
);
`
  },
  {
    version: 8,
    name: "add_file_size_metadata_to_certificates",
    sql: `
ALTER TABLE certificates ADD COLUMN original_file_size_bytes INTEGER;
ALTER TABLE certificates ADD COLUMN processed_file_size_bytes INTEGER;
`
  }
];

export const applyMigrations = (database: DatabaseSync): void => {
  database.exec(createMigrationTableSql);

  const appliedVersions = new Set<number>();
  const appliedRows = database
    .prepare("SELECT version FROM schema_migrations")
    .all() as Array<{ version: number }>;

  for (const row of appliedRows) {
    appliedVersions.add(row.version);
  }

  for (const migration of migrations) {
    if (appliedVersions.has(migration.version)) {
      continue;
    }

    database.exec("BEGIN");
    try {
      database.exec(migration.sql);
      database
        .prepare(
          "INSERT INTO schema_migrations(version, name, applied_at) VALUES(?, ?, ?)"
        )
        .run(migration.version, migration.name, new Date().toISOString());
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
};
