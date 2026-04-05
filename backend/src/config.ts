export type LlmSettings = {
  baseUrl: string;
  apiKey: string;
  model: string;
};

export const defaultLlmSettings: LlmSettings = {
  baseUrl: process.env.LLM_BASE_URL ?? "https://api.example.com/v1",
  apiKey: process.env.LLM_API_KEY ?? "__REPLACE_WITH_API_KEY__",
  model: process.env.LLM_MODEL ?? "__REPLACE_WITH_MODEL__"
};
