import { DatabaseSync } from "node:sqlite";
import { defaultLlmSettings } from "../../config.js";

export type RuntimeLlmSettings = {
  baseUrl: string;
  apiKey: string;
  model: string;
  rpmLimit: number;
};

export type StoredLlmSettings = {
  baseUrl: string;
  apiKey: string;
  model: string;
  rpmLimit: number;
  updatedAt: string;
};

type LlmSettingsRow = {
  base_url: string;
  api_key: string;
  model: string;
  rpm_limit: number;
  updated_at: string;
};

const selectStoredSettings = (database: DatabaseSync): LlmSettingsRow | undefined => {
  return database
    .prepare(
      `
      SELECT base_url,
             api_key,
             model,
             rpm_limit,
             updated_at
      FROM llm_settings
      WHERE id = 1
      `
    )
    .get() as LlmSettingsRow | undefined;
};

const seedDefaultSettings = (database: DatabaseSync): StoredLlmSettings => {
  const now = new Date().toISOString();
  database
    .prepare(
      `
      INSERT INTO llm_settings(id, base_url, api_key, model, rpm_limit, updated_at)
      VALUES(1, ?, ?, ?, ?, ?)
      `
    )
    .run(
      defaultLlmSettings.baseUrl,
      defaultLlmSettings.apiKey,
      defaultLlmSettings.model,
      60,
      now
    );

  return {
    baseUrl: defaultLlmSettings.baseUrl,
    apiKey: defaultLlmSettings.apiKey,
    model: defaultLlmSettings.model,
    rpmLimit: 60,
    updatedAt: now
  };
};

export const getStoredLlmSettings = (database: DatabaseSync): StoredLlmSettings => {
  const row = selectStoredSettings(database);
  if (!row) {
    return seedDefaultSettings(database);
  }

  return {
    baseUrl: row.base_url,
    apiKey: row.api_key,
    model: row.model,
    rpmLimit: row.rpm_limit,
    updatedAt: row.updated_at
  };
};

export const updateStoredLlmSettings = (
  database: DatabaseSync,
  input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    rpmLimit: number;
  }
): StoredLlmSettings => {
  const now = new Date().toISOString();

  const existing = selectStoredSettings(database);
  if (!existing) {
    database
      .prepare(
        `
        INSERT INTO llm_settings(id, base_url, api_key, model, rpm_limit, updated_at)
        VALUES(1, ?, ?, ?, ?, ?)
        `
      )
      .run(input.baseUrl, input.apiKey, input.model, input.rpmLimit, now);
  } else {
    database
      .prepare(
        `
        UPDATE llm_settings
        SET base_url = ?,
            api_key = ?,
            model = ?,
            rpm_limit = ?,
            updated_at = ?
        WHERE id = 1
        `
      )
      .run(input.baseUrl, input.apiKey, input.model, input.rpmLimit, now);
  }

  return {
    baseUrl: input.baseUrl,
    apiKey: input.apiKey,
    model: input.model,
    rpmLimit: input.rpmLimit,
    updatedAt: now
  };
};

export const getRuntimeLlmSettings = (database: DatabaseSync): RuntimeLlmSettings => {
  const row = getStoredLlmSettings(database);

  return {
    baseUrl: row.baseUrl,
    apiKey: row.apiKey,
    model: row.model,
    rpmLimit: row.rpmLimit
  };
};
