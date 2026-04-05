import type { CertificateStatus, MappingStatus } from "../types/upload";

export const certificateStatusLabel = (status: CertificateStatus | string): string => {
  switch (status) {
    case "uploaded":
      return "已上传";
    case "preprocessing":
      return "预处理中";
    case "queued":
      return "排队中";
    case "recognizing":
      return "识别中";
    case "needs_review":
      return "待复核";
    case "failed":
      return "失败";
    case "reviewed_confirmed":
      return "已确认";
    case "reviewed_corrected":
      return "已修正";
    case "deleted":
      return "已删除";
    default:
      return status;
  }
};

export const mappingStatusLabel = (status: MappingStatus | null): string => {
  if (status === "matched") {
    return "匹配成功";
  }
  if (status === "unmatched") {
    return "未匹配";
  }
  if (status === "ambiguous") {
    return "匹配冲突";
  }
  return "待匹配";
};
