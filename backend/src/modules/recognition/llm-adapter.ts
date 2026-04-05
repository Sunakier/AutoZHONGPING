import { readFile } from "node:fs/promises";
import { LlmSettings } from "../../config.js";
import { getStudentNamesPromptSuffix } from "./student-mapping.js";

export const RECOGNITION_PROMPT_VERSION = "v2";
export const OPENAI_COMPATIBLE_REQUEST_TIMEOUT_MS = 10 * 60 * 1000;
export const OPENAI_COMPATIBLE_RETRY_TIMEOUT_MS = 10 * 60 * 1000;

const RECOGNITION_PROMPT_CONFIG = {
  language: "zh-CN",
  outputType: "json_object",
  requiredKeys: [
    "recognizedName",
    "awardName",
    "awardDateText",
    "awardDatePrecision",
    "awardingOrg",
    "regionLevel",
    "awardLevel",
    "awardCategory",
    "recordContent",
  ] as const,
  awardDatePrecisionAllowed: ["month", "day"] as const,
  regionLevelAllowed: [
    "校级",
    "区县级",
    "地市级",
    "自治区级",
    "国家级及以上",
  ] as const,
  awardLevelAllowed: [
    "特等奖",
    "一等奖",
    "二等奖",
    "三等奖",
    "其他奖项",
    "荣誉称号",
  ] as const,
  awardCategoryAllowed: [
    "身心健康",
    "思想品德",
    "学业成就",
    "艺术素养",
  ] as const,
  awardingOrgMaxLength: 30,
  recordContentMaxLength: 100,
};

const SYSTEM_PROMPT = [
  "你是一个高度精确的奖状结构化信息抽取专家。",
  "你的唯一目标是从奖状图片中提取信息，并进行合理的格式化、拼接与逻辑推断。",
  "禁止输出任何解释、注释、Markdown格式、代码块标记（如 ```json）或多余文本。",
  "必须严格且仅输出一个合法的 JSON 对象，确保 key 完整且拼写完全一致。",
].join("\n");

const BASE_USER_PROMPT = [
  "任务：识别奖状图片内容，并严格按照规则输出单个 JSON 对象。",
  `输出语言：${RECOGNITION_PROMPT_CONFIG.language}（仅字段值使用自然语言，key 固定英文）。`,
  "",
  "【输出契约（必须完全一致且所有字段必填）】",
  JSON.stringify(
    {
      recognizedName: "",
      awardName: "",
      awardDateText: "",
      awardDatePrecision: "month",
      awardingOrg: "",
      regionLevel: "",
      awardLevel: "",
      awardCategory: "",
      recordContent: "",
    },
    null,
    2,
  ),
  "",
  "【字段提取与处理规则（严格遵守）】",
  "1. recognizedName: 提取获奖人姓名。",
  "2. awardName: 获奖项目完整名称。必须结合学期/年度/活动背景与具体称号进行拼接。例如：只看到“三好学生”，需结合前文拼接为“2025-2026学年度第一学期三好学生”。",
  "3. awardDateText: 获奖时间。禁止使用中文格式，必须转换为 yyyy-MM-dd 或 yyyy-MM 格式。例如：“2026年08月15日”应转为“2026-08-15”；“2022年9月”应转为“2022-09”。",
  `4. awardDatePrecision: 只能根据日期精度填写 ${RECOGNITION_PROMPT_CONFIG.awardDatePrecisionAllowed.map((v) => `"${v}"`).join(" 或 ")}。精确到日的填 day，只到月的填 month。`,
  `5. awardingOrg: 颁奖/落款单位。必须提取落款或印章的准确、完整名称（包括学校内部的具体部门或组织，例如“平乐中学广播站”、“政教处”等）。如有多个用逗号分隔，最大长度 ${RECOGNITION_PROMPT_CONFIG.awardingOrgMaxLength}。`,
  `6. regionLevel: 推断地域级别。只能是 [${RECOGNITION_PROMPT_CONFIG.regionLevelAllowed.join(", ")}] 之一。最低级别为“校级”。推断指南：颁奖单位为学校及其内部部门/组织（如“某某中学”、“平乐中学广播站”、“校团委”等）均一律推断为“校级”；包含县/区/教育局推断为“区县级”；包含市/州推断为“地市级”；包含省/自治区推断为“自治区级”；包含全国/国家部委推断为“国家级及以上”。`,
  `7. awardLevel: 推断获奖级别。只能是 [${RECOGNITION_PROMPT_CONFIG.awardLevelAllowed.join(", ")}] 之一。推断指南：明确写明一二三特等奖的归入对应类别；像“三好学生”、“优秀班干部”、“优秀团员”等称号，一律归入“荣誉称号”；无法明确归类的填“其他奖项”。`,
  `8. recordContent: 奖状全文内容拼接。将奖状上的零散短句（如人物、事迹、时间、单位）组合成一段连贯且语义完整的话，添加适当的中文标点符号。最大长度 ${RECOGNITION_PROMPT_CONFIG.recordContentMaxLength}。例如：“黄昱豪同学在2025-2026学年度第一学期表现优秀，被评为：三好学生。特发此状，以资鼓励。平乐县平乐中学政教处。2026年08月15日。”`,
  `9. awardCategory: 推断奖状类型。只能是 [${RECOGNITION_PROMPT_CONFIG.awardCategoryAllowed.join(", ")}] 之一。推断指南：关于"体育"方面的奖励、称号（如"校运会田径二等奖"、"男子60米金牌"）归入"身心健康"；关于"劳动与社会实践"、品德等方面的奖励、称号（如"先进个人"、"三好学生"、"优秀学生干部"、"优秀团员"、"学雷锋标兵"、"优秀志愿者"）归入"思想品德"；关于"学业"方面的奖励、称号（如"数学科学科之星荣誉称号"）归入"学业成就"；关于"艺术"方面的奖励、称号（如"硬笔书法一等奖"）归入"艺术素养"。若无法准确归类，请结合常识推断最接近的一项。`,
  "",
  "【全局约束】",
  '- 若图片中无法获取某字段信息，填空字符串 ""，不得删除该 key。',
  "- 绝对不允许返回数组、嵌套对象或新增无关字段。",
  "- 只返回 JSON 对象本体，千万不要使用 ```json 包裹文本！不要捏造图片中不存在的账号或班级信息。",
  "",
  "【识别示例参考】",
  "假设图片包含文字：“黄昱豪在2025-2026学年度第一学期表现优秀，被评为三好学生。特发此状。平乐县平乐中学政教处，2026年08月15日”",
  "你的输出必须类似于：",
  JSON.stringify(
    {
      recognizedName: "黄昱豪",
      awardName: "2025-2026学年度第一学期三好学生",
      awardDateText: "2026-08-15",
      awardDatePrecision: "day",
      awardingOrg: "平乐县平乐中学政教处",
      regionLevel: "校级",
      awardLevel: "荣誉称号",
      awardCategory: "思想品德",
      recordContent: "黄昱豪同学在2025-2026学年度第一学期表现优秀，被评为：三好学生。特发此状，以资鼓励。平乐县平乐中学政教处。2026年08月15日。"
    },
    null,
    2
  )
].join("\n");

let cachedUserPromptWithStudentNames: string | null = null;

const buildUserPrompt = async (): Promise<string> => {
  if (cachedUserPromptWithStudentNames !== null) {
    return cachedUserPromptWithStudentNames;
  }

  const studentNamesSuffix = await getStudentNamesPromptSuffix();
  cachedUserPromptWithStudentNames = `${BASE_USER_PROMPT}\n${studentNamesSuffix}`;
  return cachedUserPromptWithStudentNames;
};

export class OpenAiCompatibleHttpError extends Error {
  readonly status: number;
  readonly responseText: string;
  readonly retryAfterSeconds: number | null;

  constructor(
    status: number,
    responseText: string,
    retryAfterSeconds: number | null,
  ) {
    super(`LLM request failed with status ${status}`);
    this.name = "OpenAiCompatibleHttpError";
    this.status = status;
    this.responseText = responseText;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const parseRetryAfter = (value: string | null): number | null => {
  if (!value) {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  const deltaSeconds = Number(trimmed);
  if (Number.isFinite(deltaSeconds) && deltaSeconds >= 0) {
    return Math.ceil(deltaSeconds);
  }

  const retryAtMs = Date.parse(trimmed);
  if (Number.isNaN(retryAtMs)) {
    return null;
  }

  const milliseconds = retryAtMs - Date.now();
  if (milliseconds <= 0) {
    return 0;
  }

  return Math.ceil(milliseconds / 1000);
};

type LlmResult = {
  rawResponse: string;
  content: string;
};

type ChatCompletionResponse = {
  responseText: string;
  response: Response;
};

const createRequestTimeoutError = (
  endpoint: string,
  timeoutMs: number,
): Error => {
  const error = new Error(
    `LLM request timed out after ${timeoutMs}ms at ${endpoint}`,
  );
  error.name = "AbortError";
  return error;
};

const fetchWithTimeout = async (
  endpoint: string,
  requestBody: Record<string, unknown>,
  settings: LlmSettings,
  timeoutMs: number,
): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(createRequestTimeoutError(endpoint, timeoutMs));
  }, timeoutMs);

  try {
    return await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${settings.apiKey}`,
      },
      body: JSON.stringify(requestBody),
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw controller.signal.reason instanceof Error
        ? controller.signal.reason
        : createRequestTimeoutError(endpoint, timeoutMs);
    }

    throw error;
  } finally {
    clearTimeout(timer);
  }
};

export type LlmConnectionTestResult = {
  model: string;
  summary: string;
  rawResponse: string;
};

const joinBaseUrl = (baseUrl: string): string => {
  return `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
};

const resolveChatCompletionEndpoints = (baseUrl: string): string[] => {
  const normalized = baseUrl.replace(/\/+$/, "");

  if (/\/chat\/completions$/i.test(normalized)) {
    return [normalized];
  }

  if (/\/v1$/i.test(normalized)) {
    return [`${normalized}/chat/completions`];
  }

  return [joinBaseUrl(normalized), `${normalized}/v1/chat/completions`];
};

const sendChatCompletion = async (
  settings: LlmSettings,
  requestBody: Record<string, unknown>,
  timeoutBudgetMs: number,
): Promise<ChatCompletionResponse> => {
  const endpoints = resolveChatCompletionEndpoints(settings.baseUrl);
  const deadlineAt = Date.now() + timeoutBudgetMs;
  let lastResponse: Response | null = null;
  let lastResponseText = "";

  for (const endpoint of endpoints) {
    const timeoutMs = Math.max(1, deadlineAt - Date.now());
    const response = await fetchWithTimeout(
      endpoint,
      requestBody,
      settings,
      timeoutMs,
    );
    const responseText = await response.text();

    if (response.ok || response.status !== 404) {
      return {
        response,
        responseText,
      };
    }

    lastResponse = response;
    lastResponseText = responseText;
  }

  return {
    response:
      lastResponse ??
      new Response("No response", {
        status: 502,
        statusText: "Bad Gateway",
      }),
    responseText: lastResponseText,
  };
};

const extractMessageContent = (payload: unknown): string => {
  if (!payload || typeof payload !== "object") {
    return "";
  }

  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length < 1) {
    return "";
  }

  const firstChoice = choices[0] as {
    message?: {
      content?: unknown;
    };
  };

  const content = firstChoice?.message?.content;
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    const textFragments: string[] = [];
    for (const chunk of content) {
      if (
        chunk &&
        typeof chunk === "object" &&
        (chunk as { type?: unknown }).type === "text" &&
        typeof (chunk as { text?: unknown }).text === "string"
      ) {
        textFragments.push((chunk as { text: string }).text);
      }
    }
    return textFragments.join("\n");
  }

  return "";
};

export const recognizeWithOpenAiCompatible = async (
  settings: LlmSettings,
  processedImagePath: string,
  promptAppendix?: string,
  timeoutMs = OPENAI_COMPATIBLE_REQUEST_TIMEOUT_MS,
): Promise<LlmResult> => {
  const imageBase64 = (await readFile(processedImagePath)).toString("base64");
  const userPrompt = await buildUserPrompt();
  const userPromptWithAppendix =
    typeof promptAppendix === "string" && promptAppendix.trim().length > 0
      ? `${userPrompt}\n\n${promptAppendix.trim()}`
      : userPrompt;

  const requestBody: Record<string, unknown> = {
    model: settings.model,
    temperature: 0,
    top_p: 0.1,
    response_format: {
      type: RECOGNITION_PROMPT_CONFIG.outputType,
    },
    messages: [
      {
        role: "system",
        content: SYSTEM_PROMPT,
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: userPromptWithAppendix,
          },
          {
            type: "image_url",
            image_url: {
              url: `data:image/jpeg;base64,${imageBase64}`,
            },
          },
        ],
      },
    ],
  };

  let { response, responseText } = await sendChatCompletion(
    settings,
    requestBody,
    timeoutMs,
  );

  if (
    !response.ok &&
    response.status === 400 &&
    /response_format|json_object/i.test(responseText)
  ) {
    const fallbackBody = { ...requestBody };
    delete fallbackBody.response_format;
    const fallbackResult = await sendChatCompletion(settings, fallbackBody, timeoutMs);
    response = fallbackResult.response;
    responseText = fallbackResult.responseText;
  }

  if (!response.ok) {
    throw new OpenAiCompatibleHttpError(
      response.status,
      responseText,
      parseRetryAfter(response.headers.get("retry-after")),
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(responseText);
  } catch {
    payload = {
      raw: responseText,
    };
  }

  const rawResponse =
    typeof payload === "string" ? payload : JSON.stringify(payload);
  const content = extractMessageContent(payload);

  return {
    rawResponse,
    content,
  };
};

export const testOpenAiCompatibleConnection = async (
  settings: LlmSettings,
): Promise<LlmConnectionTestResult> => {
  const requestBody = {
    model: settings.model,
    max_tokens: 8,
    temperature: 0,
    top_p: 0.1,
    messages: [
      {
        role: "user",
        content: "Reply with OK",
      },
    ],
  };

  const { response, responseText } = await sendChatCompletion(
    settings,
    requestBody,
    OPENAI_COMPATIBLE_REQUEST_TIMEOUT_MS,
  );
  if (!response.ok) {
    throw new OpenAiCompatibleHttpError(
      response.status,
      responseText,
      parseRetryAfter(response.headers.get("retry-after")),
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(responseText);
  } catch {
    payload = {
      raw: responseText,
    };
  }

  const resolvedModel =
    payload &&
    typeof payload === "object" &&
    typeof (payload as { model?: unknown }).model === "string"
      ? (payload as { model: string }).model
      : settings.model;

  const content = extractMessageContent(payload);
  const summary = content.trim().slice(0, 160) || "Connection succeeded";
  return {
    model: resolvedModel,
    summary,
    rawResponse:
      typeof payload === "string" ? payload : JSON.stringify(payload),
  };
};
