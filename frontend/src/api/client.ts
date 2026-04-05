import type {
  CertificateDetail,
  FailureDetail,
  ReviewUpdatePayload,
  UploadListItem
} from "../types/upload";
import type {
  LlmSettingsReadResponse,
  LlmSettingsUpdatePayload,
  LlmTestConnectionPayload,
  LlmTestConnectionResponse
} from "../types/settings";

const API_BASE = "/api";

export type ExportCreateResponse = {
  exportBatchId: string;
  downloadPath: string;
  filePath: string;
  rowCount?: number;
  entryCount?: number;
  fileHash: string;
  generatedAt: string;
};

export type RerecognizeResponse = {
  duplicate?: boolean;
  inProgress?: boolean;
  message?: string;
};

export const fetchStatuses = async (): Promise<string[]> => {
  const response = await fetch(`${API_BASE}/meta/statuses`);
  if (!response.ok) {
    throw new Error("加载状态枚举失败");
  }

  const payload = (await response.json()) as { statuses: string[] };
  return payload.statuses;
};

export const fetchUploads = async (limit = 200): Promise<UploadListItem[]> => {
  const response = await fetch(`${API_BASE}/uploads?limit=${limit}`);
  if (!response.ok) {
    throw new Error("加载任务列表失败");
  }

  const payload = (await response.json()) as { uploads: UploadListItem[] };
  return payload.uploads;
};

export const fetchCertificate = async (certificateId: string): Promise<CertificateDetail> => {
  const response = await fetch(`${API_BASE}/certificates/${certificateId}`);
  if (!response.ok) {
    throw new Error("加载任务详情失败");
  }

  return (await response.json()) as CertificateDetail;
};

export const fetchFailureDetail = async (certificateId: string): Promise<FailureDetail> => {
  const response = await fetch(`${API_BASE}/uploads/${certificateId}/failure`);
  if (!response.ok) {
    throw new Error("加载失败详情失败");
  }

  return (await response.json()) as FailureDetail;
};

export const uploadEndpoint = `${API_BASE}/uploads`;

export const thumbnailUrl = (certificateId: string): string => {
  return `${API_BASE}/uploads/${certificateId}/thumbnail`;
};

export const updateCertificateReview = async (
  certificateId: string,
  payload: ReviewUpdatePayload
): Promise<CertificateDetail> => {
  const response = await fetch(`${API_BASE}/certificates/${certificateId}/review`, {
    method: "PATCH",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    throw new Error("保存修改失败");
  }

  return (await response.json()) as CertificateDetail;
};

export const transitionCertificate = async (certificateId: string, status: string): Promise<void> => {
  const response = await fetch(`${API_BASE}/certificates/${certificateId}/status`, {
    method: "PATCH",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify({ status })
  });

  if (!response.ok) {
    throw new Error("状态更新失败");
  }
};

export const rerecognizeCertificate = async (certificateId: string): Promise<RerecognizeResponse> => {
  const response = await fetch(`${API_BASE}/certificates/${certificateId}/re-recognize`, {
    method: "POST"
  });

  if (!response.ok) {
    const errorPayload = (await response.json().catch(() => null)) as
      | { message?: string }
      | null;
    throw new Error(errorPayload?.message ?? "重新识别任务提交失败");
  }

  return (await response.json().catch(() => ({}))) as RerecognizeResponse;
};

export const fetchLlmSettings = async (): Promise<LlmSettingsReadResponse> => {
  const response = await fetch(`${API_BASE}/settings/llm`);
  if (!response.ok) {
    throw new Error("加载 LLM 设置失败");
  }

  return (await response.json()) as LlmSettingsReadResponse;
};

export const saveLlmSettings = async (
  payload: LlmSettingsUpdatePayload
): Promise<LlmSettingsReadResponse> => {
  const response = await fetch(`${API_BASE}/settings/llm`, {
    method: "PUT",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const errorPayload = (await response.json().catch(() => null)) as
      | { message?: string }
      | null;
    throw new Error(errorPayload?.message ?? "保存 LLM 设置失败");
  }

  return (await response.json()) as LlmSettingsReadResponse;
};

export const testLlmConnection = async (
  payload: LlmTestConnectionPayload
): Promise<LlmTestConnectionResponse> => {
  const response = await fetch(`${API_BASE}/settings/llm/test-connection`, {
    method: "POST",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const errorPayload = (await response.json().catch(() => null)) as
      | { message?: string }
      | null;
    throw new Error(errorPayload?.message ?? "测试连接失败");
  }

  return (await response.json()) as LlmTestConnectionResponse;
};

export const createXlsExport = async (certificateIds?: string[]): Promise<ExportCreateResponse> => {
  const response = await fetch(`${API_BASE}/exports/xls`, {
    method: "POST",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify({ certificateIds })
  });

  if (!response.ok) {
    const errorPayload = (await response.json().catch(() => null)) as
      | { message?: string }
      | null;
    throw new Error(errorPayload?.message ?? "生成 XLS 导出失败");
  }

  return (await response.json()) as ExportCreateResponse;
};

export const createZipExport = async (
  exportBatchId: string,
  imageSource: "original" | "normalized" = "original",
  includeSummaryXlsx = false
): Promise<ExportCreateResponse> => {
  const response = await fetch(`${API_BASE}/exports/zip`, {
    method: "POST",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify({ exportBatchId, imageSource, includeSummaryXlsx })
  });

  if (!response.ok) {
    const errorPayload = (await response.json().catch(() => null)) as
      | { message?: string }
      | null;
    throw new Error(errorPayload?.message ?? "生成 ZIP 导出失败");
  }

  return (await response.json()) as ExportCreateResponse;
};
