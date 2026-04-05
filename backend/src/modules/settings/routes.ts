import { FastifyInstance } from "fastify";
import { getDatabase } from "../../db/connection.js";
import {
  OpenAiCompatibleHttpError,
  testOpenAiCompatibleConnection
} from "../recognition/llm-adapter.js";
import {
  getStoredLlmSettings,
  updateStoredLlmSettings
} from "./repository.js";

type UpdateLlmSettingsBody = {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  rpmLimit?: number;
};

type TestConnectionBody = {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
};

const maskApiKey = (apiKey: string): string => {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return "";
  }

  if (trimmed.length <= 8) {
    return `${"*".repeat(Math.max(0, trimmed.length - 2))}${trimmed.slice(-2)}`;
  }

  return `${trimmed.slice(0, 4)}${"*".repeat(trimmed.length - 6)}${trimmed.slice(-2)}`;
};

const parseRequiredTrimmedString = (
  value: unknown,
  fieldName: string
): { ok: true; value: string } | { ok: false; message: string } => {
  if (typeof value !== "string") {
    return {
      ok: false,
      message: `${fieldName} is required`
    };
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return {
      ok: false,
      message: `${fieldName} is required`
    };
  }

  return { ok: true, value: trimmed };
};

const parseBaseUrl = (
  value: unknown
): { ok: true; value: string } | { ok: false; message: string } => {
  const parsed = parseRequiredTrimmedString(value, "baseUrl");
  if (!parsed.ok) {
    return parsed;
  }

  try {
    const url = new URL(parsed.value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return {
        ok: false,
        message: "baseUrl must use http or https"
      };
    }
  } catch {
    return {
      ok: false,
      message: "baseUrl must be a valid URL"
    };
  }

  return parsed;
};

const parseRpmLimit = (
  value: unknown
): { ok: true; value: number } | { ok: false; message: string } => {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    return {
      ok: false,
      message: "rpmLimit must be a positive integer"
    };
  }

  return { ok: true, value };
};

export const registerSettingsRoutes = (app: FastifyInstance): void => {
  app.get("/api/settings/llm", async () => {
    const settings = getStoredLlmSettings(getDatabase());
    return {
      baseUrl: settings.baseUrl,
      model: settings.model,
      rpmLimit: settings.rpmLimit,
      apiKeyMasked: maskApiKey(settings.apiKey),
      updatedAt: settings.updatedAt
    };
  });

  app.put<{ Body: UpdateLlmSettingsBody }>("/api/settings/llm", async (request, reply) => {
    const baseUrl = parseBaseUrl(request.body?.baseUrl);
    if (!baseUrl.ok) {
      return reply.status(400).send({
        code: "INVALID_REQUEST",
        message: baseUrl.message
      });
    }

    const apiKey = parseRequiredTrimmedString(request.body?.apiKey, "apiKey");
    if (!apiKey.ok) {
      return reply.status(400).send({
        code: "INVALID_REQUEST",
        message: apiKey.message
      });
    }

    const model = parseRequiredTrimmedString(request.body?.model, "model");
    if (!model.ok) {
      return reply.status(400).send({
        code: "INVALID_REQUEST",
        message: model.message
      });
    }

    const rpmLimit = parseRpmLimit(request.body?.rpmLimit);
    if (!rpmLimit.ok) {
      return reply.status(400).send({
        code: "INVALID_REQUEST",
        message: rpmLimit.message
      });
    }

    const updated = updateStoredLlmSettings(getDatabase(), {
      baseUrl: baseUrl.value,
      apiKey: apiKey.value,
      model: model.value,
      rpmLimit: rpmLimit.value
    });

    return reply.send({
      baseUrl: updated.baseUrl,
      model: updated.model,
      rpmLimit: updated.rpmLimit,
      apiKeyMasked: maskApiKey(updated.apiKey),
      updatedAt: updated.updatedAt
    });
  });

  app.post<{ Body: TestConnectionBody }>("/api/settings/llm/test-connection", async (request, reply) => {
    const baseUrl = parseBaseUrl(request.body?.baseUrl);
    if (!baseUrl.ok) {
      return reply.status(400).send({
        code: "INVALID_REQUEST",
        message: baseUrl.message
      });
    }

    const apiKey = parseRequiredTrimmedString(request.body?.apiKey, "apiKey");
    if (!apiKey.ok) {
      return reply.status(400).send({
        code: "INVALID_REQUEST",
        message: apiKey.message
      });
    }

    const model = parseRequiredTrimmedString(request.body?.model, "model");
    if (!model.ok) {
      return reply.status(400).send({
        code: "INVALID_REQUEST",
        message: model.message
      });
    }

    try {
      const result = await testOpenAiCompatibleConnection({
        baseUrl: baseUrl.value,
        apiKey: apiKey.value,
        model: model.value
      });

      return reply.send({
        ok: true,
        model: result.model,
        summary: result.summary
      });
    } catch (error) {
      if (error instanceof OpenAiCompatibleHttpError) {
        return reply.status(502).send({
          code: "CONNECTION_TEST_FAILED",
          message: `HTTP_${error.status}: ${error.responseText}`
        });
      }

      const message = error instanceof Error ? error.message : "Connection test failed";
      return reply.status(502).send({
        code: "CONNECTION_TEST_FAILED",
        message
      });
    }
  });
};
