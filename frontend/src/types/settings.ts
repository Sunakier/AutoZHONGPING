export type LlmSettingsReadResponse = {
  baseUrl: string;
  model: string;
  rpmLimit: number;
  apiKeyMasked: string;
  updatedAt: string;
};

export type LlmSettingsUpdatePayload = {
  baseUrl: string;
  apiKey: string;
  model: string;
  rpmLimit: number;
};

export type LlmTestConnectionPayload = {
  baseUrl: string;
  apiKey: string;
  model: string;
};

export type LlmTestConnectionResponse = {
  ok: true;
  model: string;
  summary: string;
};
