import { RecognitionFields } from "../certificates/repository.js";

const AWARD_DATE_PRECISION_SET = new Set(["month", "day"]);
const AWARD_CATEGORY_SET = new Set(["身心健康", "思想品德", "学业成就", "艺术素养"]);
const REQUIRED_RECOGNITION_KEYS = [
  "recognizedName",
  "awardName",
  "awardDateText",
  "awardDatePrecision",
  "awardingOrg",
  "regionLevel",
  "awardLevel",
  "awardCategory",
  "recordContent"
] as const;

export class RecognitionParseError extends Error {
  readonly rawContent: string;

  constructor(message: string, rawContent: string) {
    super(message);
    this.name = "RecognitionParseError";
    this.rawContent = rawContent;
  }
}

const normalizeText = (value: string): string => value.trim();

const removeFence = (value: string): string => {
  const trimmed = value.trim();
  if (trimmed.startsWith("```")) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
  }

  return trimmed;
};

const parseJsonLike = (value: string): Record<string, unknown> => {
  const stripped = removeFence(value);
  try {
    const parsed = JSON.parse(stripped);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const start = stripped.indexOf("{");
    const end = stripped.lastIndexOf("}");
    if (start >= 0 && end > start) {
      const segment = stripped.slice(start, end + 1);
      try {
        const parsed = JSON.parse(segment);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
      }
    }
  }

  throw new RecognitionParseError("Model output is not valid JSON object", value);
};

const validateShape = (payload: Record<string, unknown>, rawContent: string): void => {
  const keys = Object.keys(payload);
  const missing = REQUIRED_RECOGNITION_KEYS.filter((key) => !keys.includes(key));
  if (missing.length > 0) {
    throw new RecognitionParseError(
      `Model output missing required field(s): ${missing.join(", ")}`,
      rawContent
    );
  }

  const unexpected = keys.filter((key) => !REQUIRED_RECOGNITION_KEYS.includes(key as never));
  if (unexpected.length > 0) {
    throw new RecognitionParseError(
      `Model output contains unexpected field(s): ${unexpected.join(", ")}`,
      rawContent
    );
  }
};

const readString = (
  payload: Record<string, unknown>,
  key: string,
  rawContent: string,
  options?: { maxLength?: number; allowEmpty?: boolean; enforceMaxLength?: boolean }
): string => {
  const value = payload[key];
  if (typeof value !== "string") {
    throw new RecognitionParseError(`Field '${key}' must be string`, rawContent);
  }

  const normalized = normalizeText(value);
  if (!normalized && !options?.allowEmpty) {
    throw new RecognitionParseError(`Field '${key}' cannot be empty`, rawContent);
  }

  const shouldEnforceMaxLength = options?.enforceMaxLength !== false;
  if (shouldEnforceMaxLength && options?.maxLength && normalized.length > options.maxLength) {
    throw new RecognitionParseError(
      `Field '${key}' exceeds max length ${options.maxLength}`,
      rawContent
    );
  }

  return normalized;
};

const parseRecognitionContentInternal = (
  content: string,
  options?: { enforceLengthValidation?: boolean }
): RecognitionFields => {
  const enforceLengthValidation = options?.enforceLengthValidation !== false;

  if (!content.trim()) {
    throw new RecognitionParseError("Model output content is empty", content);
  }

  const payload = parseJsonLike(content);
  validateShape(payload, content);
  const awardDatePrecisionRaw = readString(payload, "awardDatePrecision", content, {
    allowEmpty: true
  });
  const awardDatePrecisionValue = awardDatePrecisionRaw || "month";

  if (!AWARD_DATE_PRECISION_SET.has(awardDatePrecisionValue)) {
    throw new RecognitionParseError(
      "Field 'awardDatePrecision' must be one of: month, day",
      content
    );
  }

  const awardCategoryValue = readString(payload, "awardCategory", content, {
    allowEmpty: false
  });

  if (!AWARD_CATEGORY_SET.has(awardCategoryValue)) {
    throw new RecognitionParseError(
      "Field 'awardCategory' must be one of: 身心健康, 思想品德, 学业成就, 艺术素养",
      content
    );
  }

  return {
    recognizedName: readString(payload, "recognizedName", content, { allowEmpty: true }),
    awardName: readString(payload, "awardName", content, { allowEmpty: true }),
    awardDateText: readString(payload, "awardDateText", content, { allowEmpty: true }),
    awardDatePrecision: awardDatePrecisionValue as "month" | "day",
    awardingOrg: readString(payload, "awardingOrg", content, {
      maxLength: 30,
      allowEmpty: true,
      enforceMaxLength: enforceLengthValidation
    }),
    regionLevel: readString(payload, "regionLevel", content, { allowEmpty: true }),
    awardLevel: readString(payload, "awardLevel", content, { allowEmpty: true }),
    awardCategory: awardCategoryValue as "身心健康" | "思想品德" | "学业成就" | "艺术素养",
    recordContent: readString(payload, "recordContent", content, {
      maxLength: 100,
      allowEmpty: true,
      enforceMaxLength: enforceLengthValidation
    })
  };
};

export const parseRecognitionContent = (content: string): RecognitionFields => {
  return parseRecognitionContentInternal(content, {
    enforceLengthValidation: true
  });
};

export const parseRecognitionContentLenient = (content: string): RecognitionFields => {
  return parseRecognitionContentInternal(content, {
    enforceLengthValidation: false
  });
};
