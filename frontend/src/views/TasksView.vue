<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import StatusBadge from "../components/StatusBadge.vue";
import AppButton from "../components/AppButton.vue";
import {
  fetchFailureDetail,
  fetchStatuses,
  fetchUploads,
  thumbnailUrl,
  transitionCertificate
} from "../api/client";
import type { FailureDetail, MappingStatus, UploadListItem } from "../types/upload";
import { certificateStatusLabel, mappingStatusLabel } from "../utils/status-labels";

const rows = ref<UploadListItem[]>([]);
const statusOptions = ref<string[]>([]);
const selectedStatus = ref<string>("all");
const selectedName = ref<string>("all");
const nameKeyword = ref("");
const onlyMissingRequired = ref(false);
const onlyDuplicateCandidates = ref(false);
const loading = ref(false);
const errorText = ref("");
const failureDialog = ref<FailureDetail | null>(null);
const nowTick = ref(Date.now());
const deletingCertificateIds = ref<Set<string>>(new Set());
const approvingCertificateIds = ref<Set<string>>(new Set());

const connectionState = ref<"connected" | "reconnecting">("connected");
const retryAttempt = ref(0);
const reconnectDelayMs = ref(5000);

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let tickTimer: ReturnType<typeof setInterval> | null = null;

const BASE_POLL_MS = 5000;
const MAX_POLL_MS = 60000;
const ACTIVE_PROCESSING_STATUSES = new Set(["queued", "preprocessing", "recognizing"]);

const isNetworkError = (error: unknown): boolean => {
  if (!(error instanceof Error)) {
    return false;
  }
  return /Failed to fetch|NetworkError|network/i.test(error.message);
};

const schedulePoll = (delayMs: number): void => {
  if (pollTimer) {
    clearTimeout(pollTimer);
  }
  pollTimer = setTimeout(() => {
    void loadRows(true);
  }, delayMs);
};

const displayStatus = (status: string): string => certificateStatusLabel(status);
const displayFilterStatus = (status: string): string =>
  status === "all" ? "全部" : certificateStatusLabel(status);

const normalizeText = (value: string | null | undefined): string => (value ?? "").trim().toLowerCase();

const bigrams = (value: string): Set<string> => {
  const normalized = normalizeText(value).replace(/\s+/g, "");
  if (normalized.length < 2) {
    return new Set(normalized ? [normalized] : []);
  }

  const set = new Set<string>();
  for (let index = 0; index < normalized.length - 1; index += 1) {
    set.add(normalized.slice(index, index + 2));
  }
  return set;
};

const diceSimilarity = (left: string, right: string): number => {
  const a = bigrams(left);
  const b = bigrams(right);
  if (a.size === 0 || b.size === 0) {
    return 0;
  }

  let overlap = 0;
  for (const token of a) {
    if (b.has(token)) {
      overlap += 1;
    }
  }

  return (2 * overlap) / (a.size + b.size);
};

const displayName = (row: UploadListItem): string =>
  row.studentName?.trim() || row.recognizedName?.trim() || "待识别";

const displayAwardName = (row: UploadListItem): string => row.awardName?.trim() || "奖项待识别";
const displayClass = (row: UploadListItem): string => row.studentClass?.trim() || "待匹配";
const displayUser = (row: UploadListItem): string => row.studentUser?.trim() || "待匹配";

const searchableText = (row: UploadListItem): string => {
  return [
    row.certificateId,
    displayName(row),
    row.studentName,
    row.recognizedName,
    row.studentUser,
    row.studentClass,
    row.awardName,
    row.awardDateText,
    row.awardCategory,
    row.awardLevel,
    row.regionLevel,
    row.awardingOrg,
    row.lastError
  ]
    .map((part) => normalizeText(part))
    .filter(Boolean)
    .join(" ");
};

const statusTone = (
  status: string,
  jobStatus: UploadListItem["jobStatus"]
): "neutral" | "success" | "danger" | "warning" | "info" => {
  if (status === "failed") return "danger";
  if (status === "reviewed_confirmed" || status === "reviewed_corrected") return "success";
  if (status === "needs_review") return "warning";
  if (ACTIVE_PROCESSING_STATUSES.has(status) || jobStatus === "retry_scheduled") return "info";
  return "neutral";
};

const mappingTone = (status: MappingStatus | null): "neutral" | "success" | "danger" | "warning" => {
  if (status === "matched") return "success";
  if (status === "unmatched") return "warning";
  if (status === "ambiguous") return "danger";
  return "neutral";
};

const formatDuration = (milliseconds: number): string => {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours > 0 ? `${hours}h ${minutes}m ${seconds}s` : `${minutes}m ${seconds}s`;
};

const formatBytes = (bytes: number | null): string => {
  if (!bytes || bytes <= 0) return "--";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const compressionRatioLabel = (row: UploadListItem): string => {
  if (!row.originalFileSizeBytes || !row.processedFileSizeBytes || row.originalFileSizeBytes <= 0) return "--";
  const ratio = ((row.originalFileSizeBytes - row.processedFileSizeBytes) / row.originalFileSizeBytes) * 100;
  return `${ratio.toFixed(1)}%`;
};

const getRunningDuration = (row: UploadListItem): string => {
  if (!(row.status === "recognizing" || row.jobStatus === "running") || !row.startedAt) return "--";
  const startMs = Date.parse(row.startedAt);
  if (Number.isNaN(startMs)) return "--";
  return formatDuration(nowTick.value - startMs);
};

const queueHint = (row: UploadListItem): string => {
  if (
    hasMissingManualFields(row) &&
    (row.status === "needs_review" || row.status === "failed" || row.status === "reviewed_corrected")
  ) {
    return "存在留空关键字段（账号/班级/获奖时间等），请人工补全后再标记通过。";
  }

  if (isOverlengthManualFix(row)) {
    return "识别结果已保存，但存在超长字段（如内容/单位），请进入复核页手动修正后再通过。";
  }

  if (row.status === "failed") return "识别失败，请查看原因后再处理";
  if (row.status === "recognizing" || row.jobStatus === "running") {
    return `识别中 · 已运行 ${getRunningDuration(row)} · 已尝试 ${row.executionAttempts}/${row.maxAttempts || 1}`;
  }
  if (row.jobStatus === "retry_scheduled") {
    const nextRun = row.nextRunAt ? new Date(row.nextRunAt).toLocaleTimeString() : "稍后";
    return `等待重试 · 下次执行 ${nextRun} · 已尝试 ${row.executionAttempts}/${row.maxAttempts}`;
  }
  if (row.status === "queued" || row.status === "preprocessing" || row.jobStatus === "queued") {
    return `排队中 · 已尝试 ${row.executionAttempts}/${row.maxAttempts || 1}`;
  }
  return "";
};

const isOverlengthManualFix = (row: UploadListItem): boolean => {
  const message = (row.lastError ?? "").toLowerCase();
  return message.includes("exceeds max length") || message.includes("manually correct overlength");
};

const canDeleteDirectly = (row: UploadListItem): boolean =>
  row.status === "needs_review" ||
  row.status === "failed" ||
  row.status === "reviewed_confirmed" ||
  row.status === "reviewed_corrected";

const hasText = (value: string | null | undefined): boolean => {
  return typeof value === "string" && value.trim().length > 0;
};

const duplicateSignature = (row: UploadListItem): string => {
  const person = normalizeText(row.studentName ?? row.recognizedName);
  const awardName = normalizeText(row.awardName);
  const awardDateText = normalizeText(row.awardDateText);
  const awardingOrg = normalizeText(row.awardingOrg);

  if (!person || !awardName || !awardDateText || !awardingOrg) {
    return "";
  }

  return [person, awardName, awardDateText, awardingOrg].join("|");
};

const duplicateKeyCounts = computed(() => {
  const counts = new Map<string, number>();
  for (const row of rows.value) {
    if (row.status === "deleted") {
      continue;
    }

    const signature = duplicateSignature(row);
    if (!signature) {
      continue;
    }

    counts.set(signature, (counts.get(signature) ?? 0) + 1);
  }

  return counts;
});

const duplicateClusterSize = (row: UploadListItem): number => {
  const signature = duplicateSignature(row);
  if (!signature) {
    return 0;
  }

  return duplicateKeyCounts.value.get(signature) ?? 0;
};

const isPossibleDuplicate = (row: UploadListItem): boolean => duplicateClusterSize(row) >= 2;

const hasMissingManualFields = (row: UploadListItem): boolean => {
  return (
    !hasText(row.studentName ?? row.recognizedName) ||
    !hasText(row.studentUser) ||
    !hasText(row.studentClass) ||
    !hasText(row.awardName) ||
    !hasText(row.awardDateText) ||
    !hasText(row.regionLevel) ||
    !hasText(row.awardLevel) ||
    !hasText(row.awardCategory) ||
    !hasText(row.awardingOrg)
  );
};

const hasRequiredApprovalFields = (row: UploadListItem): boolean => {
  return (
    hasText(row.studentName ?? row.recognizedName) &&
    hasText(row.studentUser) &&
    hasText(row.studentClass) &&
    hasText(row.awardName) &&
    hasText(row.awardDateText) &&
    hasText(row.regionLevel) &&
    hasText(row.awardLevel) &&
    hasText(row.awardCategory) &&
    hasText(row.awardingOrg) &&
    !isOverlengthManualFix(row)
  );
};

const canQuickApprove = (row: UploadListItem): boolean =>
  (row.status === "needs_review" || row.status === "failed" || row.status === "reviewed_corrected") &&
  hasRequiredApprovalFields(row);

const deleting = (certificateId: string): boolean => deletingCertificateIds.value.has(certificateId);
const approving = (certificateId: string): boolean => approvingCertificateIds.value.has(certificateId);

const removeCertificate = async (row: UploadListItem): Promise<void> => {
  if (!canDeleteDirectly(row) || deleting(row.certificateId)) return;

  const set = new Set(deletingCertificateIds.value);
  set.add(row.certificateId);
  deletingCertificateIds.value = set;
  errorText.value = "";

  try {
    await transitionCertificate(row.certificateId, "deleted");
    rows.value = rows.value.filter((item) => item.certificateId !== row.certificateId);
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : "删除失败";
  } finally {
    const cleanup = new Set(deletingCertificateIds.value);
    cleanup.delete(row.certificateId);
    deletingCertificateIds.value = cleanup;
  }
};

const quickApprove = async (row: UploadListItem): Promise<void> => {
  if (!canQuickApprove(row) || approving(row.certificateId)) return;

  const set = new Set(approvingCertificateIds.value);
  set.add(row.certificateId);
  approvingCertificateIds.value = set;
  errorText.value = "";

  try {
    await transitionCertificate(row.certificateId, "reviewed_confirmed");
    rows.value = rows.value.map((item) =>
      item.certificateId === row.certificateId ? { ...item, status: "reviewed_confirmed" } : item
    );
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : "一键核对通过失败";
  } finally {
    const cleanup = new Set(approvingCertificateIds.value);
    cleanup.delete(row.certificateId);
    approvingCertificateIds.value = cleanup;
  }
};

const isRegionUncertain = (row: UploadListItem): boolean => {
  const needsField =
    row.status === "needs_review" || row.status === "reviewed_confirmed" || row.status === "reviewed_corrected";
  if (!needsField) return false;
  return !row.regionLevel || row.regionLevel.trim().length === 0;
};

const visibleRows = computed(() => {
  const nonDeletedRows = rows.value.filter((row) => row.status !== "deleted");
  const byStatus =
    selectedStatus.value === "all"
      ? nonDeletedRows
      : nonDeletedRows.filter((row) => row.status === selectedStatus.value);

  const byNameSelect =
    selectedName.value === "all"
      ? byStatus
      : byStatus.filter((row) => displayName(row) === selectedName.value);

  const keyword = nameKeyword.value.trim().toLowerCase();
  const byName = keyword
    ? byNameSelect.filter((row) => {
        const text = searchableText(row);
        if (text.includes(keyword)) {
          return true;
        }

        return diceSimilarity(keyword, text) >= 0.2;
      })
    : byNameSelect;

  const byMissingRequired = onlyMissingRequired.value
    ? byName.filter((row) => hasMissingManualFields(row))
    : byName;

  const byDuplicate = onlyDuplicateCandidates.value
    ? byMissingRequired.filter((row) => isPossibleDuplicate(row))
    : byMissingRequired;

  return [...byDuplicate].sort((a, b) => Date.parse(b.uploadedAt) - Date.parse(a.uploadedAt));
});

const missingRequiredCount = computed(() => rows.value.filter((row) => row.status !== "deleted" && hasMissingManualFields(row)).length);
const duplicateCandidatesCount = computed(() => rows.value.filter((row) => row.status !== "deleted" && isPossibleDuplicate(row)).length);

const availableNames = computed(() => {
  const set = new Set<string>();
  for (const row of rows.value) {
    const name = displayName(row);
    if (name && name !== "待识别") {
      set.add(name);
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b, "zh-CN"));
});

const hasActiveQueueRows = computed(() =>
  visibleRows.value.some((row) => ACTIVE_PROCESSING_STATUSES.has(row.status) || row.jobStatus === "retry_scheduled")
);

const reconnectingLabel = computed(() => {
  if (connectionState.value !== "reconnecting") return "";
  return `连接中断，${Math.ceil(reconnectDelayMs.value / 1000)} 秒后自动重连（第 ${retryAttempt.value + 1} 次）`;
});

const loadRows = async (silent = false): Promise<void> => {
  if (!silent) loading.value = true;

  try {
    const [statuses, uploads] = await Promise.all([fetchStatuses(), fetchUploads(300)]);
    statusOptions.value = statuses.filter((status) => status !== "deleted");
    rows.value = uploads;
    connectionState.value = "connected";
    retryAttempt.value = 0;
    reconnectDelayMs.value = BASE_POLL_MS;
    schedulePoll(BASE_POLL_MS);
  } catch (error) {
    if (isNetworkError(error)) {
      connectionState.value = "reconnecting";
      reconnectDelayMs.value = Math.min(MAX_POLL_MS, 2000 * 2 ** retryAttempt.value);
      retryAttempt.value += 1;
      schedulePoll(reconnectDelayMs.value);
      if (!silent) errorText.value = "";
    } else {
      errorText.value = error instanceof Error ? error.message : "加载任务失败";
      schedulePoll(BASE_POLL_MS);
    }
  } finally {
    if (!silent) loading.value = false;
  }
};

const forceReconnect = async (): Promise<void> => {
  retryAttempt.value = 0;
  reconnectDelayMs.value = 1000;
  connectionState.value = "reconnecting";
  await loadRows(true);
};

const showFailure = async (certificateId: string): Promise<void> => {
  try {
    failureDialog.value = await fetchFailureDetail(certificateId);
  } catch (error) {
    failureDialog.value = {
      certificateId,
      status: "failed",
      hasFailure: true,
      reason: error instanceof Error ? error.message : "无法读取失败详情",
      source: "upload_or_preprocess",
      occurredAt: null
    };
  }
};

onMounted(() => {
  void loadRows();
  tickTimer = setInterval(() => {
    nowTick.value = Date.now();
  }, 1000);
});

onBeforeUnmount(() => {
  if (pollTimer) clearTimeout(pollTimer);
  if (tickTimer) clearInterval(tickTimer);
});
</script>

<template>
  <section class="tasks-view">
    <header class="tasks-header">
      <div class="heading">
        <h2>任务列表</h2>
        <p class="summary">大屏紧凑模式：更多信息同屏展示，自动刷新识别状态。</p>
      </div>

      <div class="filters-row">
        <div class="field-inline">
          <label for="status-filter">状态</label>
          <select id="status-filter" v-model="selectedStatus" data-testid="tasks-status-filter">
            <option value="all">全部</option>
            <option v-for="status in statusOptions" :key="status" :value="status">{{ displayFilterStatus(status) }}</option>
          </select>
        </div>
        <div class="field-inline grow">
          <label for="name-filter">姓名/奖项/单位</label>
          <input id="name-filter" v-model="nameKeyword" type="text" placeholder="搜索关键词" data-testid="tasks-name-filter" />
        </div>
        <div class="field-inline">
          <label for="name-select">姓名下拉</label>
          <select id="name-select" v-model="selectedName" data-testid="tasks-name-select">
            <option value="all">全部姓名</option>
            <option v-for="name in availableNames" :key="name" :value="name">{{ name }}</option>
          </select>
        </div>
        <AppButton
          variant="secondary"
          :class="{ 'filter-button--active': onlyMissingRequired }"
          data-testid="tasks-missing-required-filter"
          @click="onlyMissingRequired = !onlyMissingRequired"
        >
          {{ onlyMissingRequired ? "显示全部任务" : `一键查看关键字段留空（${missingRequiredCount}）` }}
        </AppButton>
        <AppButton
          variant="secondary"
          :class="{ 'filter-button--active': onlyDuplicateCandidates }"
          data-testid="tasks-duplicate-candidates-filter"
          @click="onlyDuplicateCandidates = !onlyDuplicateCandidates"
        >
          {{ onlyDuplicateCandidates ? "显示全部任务" : `一键标记相同奖状（${duplicateCandidatesCount}）` }}
        </AppButton>
        <AppButton variant="secondary" @click="loadRows()">刷新</AppButton>
      </div>
    </header>

    <div v-if="connectionState === 'reconnecting'" class="reconnect-banner" data-testid="reconnect-banner">
      <span class="spinner" aria-hidden="true"></span>
      <span>{{ reconnectingLabel }}</span>
      <AppButton variant="secondary" @click="forceReconnect">立即重连</AppButton>
    </div>

    <div v-if="hasActiveQueueRows" class="queue-banner" data-testid="tasks-queue-banner">
      <strong>识别队列运行中：</strong>
      当前存在排队/识别任务，建议先等待完成再集中批量操作。
    </div>

    <p v-if="loading">正在加载任务...</p>
    <p v-if="errorText" class="error-text">{{ errorText }}</p>

    <div v-if="!loading" class="task-grid" data-testid="tasks-table">
      <article
        v-for="row in visibleRows"
        :key="row.certificateId"
        class="task-card"
        :class="{ 'task-card--warn': isRegionUncertain(row), 'task-card--duplicate': isPossibleDuplicate(row) }"
        data-testid="tasks-row"
      >
        <div class="thumb-wrap">
          <img class="thumb" :src="thumbnailUrl(row.certificateId)" alt="缩略图" loading="lazy" />
          <div class="hover-preview">
            <img :src="thumbnailUrl(row.certificateId)" alt="大图预览" loading="lazy" />
          </div>
        </div>

        <div class="task-main">
          <div class="task-main-head">
            <div>
              <h3>{{ displayName(row) }}</h3>
              <p class="award-line">{{ displayAwardName(row) }}</p>
            </div>
            <StatusBadge :label="displayStatus(row.status)" :tone="statusTone(row.status, row.jobStatus)" />
          </div>

          <div class="badge-row">
            <StatusBadge :label="mappingStatusLabel(row.mappingStatus)" :tone="mappingTone(row.mappingStatus)" />
            <StatusBadge :label="row.awardCategory?.trim() || '奖状类别待核对'" :tone="row.awardCategory ? 'info' : 'warning'" />
            <StatusBadge :label="row.regionLevel?.trim() || '地域级别待确认'" :tone="isRegionUncertain(row) ? 'danger' : 'neutral'" />
            <StatusBadge :label="row.awardLevel?.trim() || '奖项级别待确认'" tone="neutral" />
            <StatusBadge v-if="isOverlengthManualFix(row)" label="字段超长待修正" tone="danger" />
            <StatusBadge v-if="isPossibleDuplicate(row)" :label="`疑似重复奖状（${duplicateClusterSize(row)}条）`" tone="danger" />
          </div>

          <p class="meta-row major">
            <span><strong>颁发时间</strong> {{ row.awardDateText || "待识别" }}</span>
            <span><strong>颁发单位</strong> {{ row.awardingOrg || "待识别" }}</span>
            <span><strong>班级</strong> {{ displayClass(row) }}</span>
            <span><strong>账号</strong> {{ displayUser(row) }}</span>
          </p>

          <p class="meta-row">
            <span>上传 {{ new Date(row.uploadedAt).toLocaleString() }}</span>
            <span>原图 {{ formatBytes(row.originalFileSizeBytes) }}</span>
            <span>识别图 {{ formatBytes(row.processedFileSizeBytes) }}</span>
            <span>压缩率 {{ compressionRatioLabel(row) }}</span>
            <span>识别耗时 {{ row.latestElapsedMs ? formatDuration(row.latestElapsedMs) : "--" }}</span>
          </p>

          <p v-if="queueHint(row)" class="queue-hint">{{ queueHint(row) }}</p>
          <p v-if="isPossibleDuplicate(row)" class="duplicate-hint">检测到同姓名/奖状名称/颁发时间/单位相同，请重点核对是否重复上传。</p>
        </div>

        <div class="task-actions">
          <a v-if="row.status === 'failed'" href="#" data-testid="failed-reason-link" @click.prevent="showFailure(row.certificateId)">查看失败原因</a>
          <span v-else-if="row.lastError" class="hint-link" :title="row.lastError">识别中断：{{ row.lastError }}</span>

          <RouterLink :to="{ path: `/review/${row.certificateId}`, query: { status: selectedStatus } }" data-testid="review-entry-link">进入复核</RouterLink>

          <div class="inline-actions">
            <AppButton variant="primary" :disabled="!canQuickApprove(row) || approving(row.certificateId)" @click="quickApprove(row)">
              {{ approving(row.certificateId) ? "处理中..." : "一键核对通过" }}
            </AppButton>
            <AppButton variant="danger" :disabled="!canDeleteDirectly(row) || deleting(row.certificateId)" @click="removeCertificate(row)">
              {{ deleting(row.certificateId) ? "删除中..." : "直接删除" }}
            </AppButton>
          </div>
        </div>
      </article>

      <p v-if="visibleRows.length === 0" class="empty-text">当前筛选下没有任务</p>
    </div>

    <dialog :open="Boolean(failureDialog)" class="failure-dialog">
      <h3>失败详情</h3>
      <p v-if="failureDialog"><strong>来源：</strong>{{ failureDialog.source === "recognition_attempt" ? "识别阶段" : "上传或预处理阶段" }}</p>
      <p v-if="failureDialog"><strong>原因：</strong>{{ failureDialog.reason }}</p>
      <p v-if="failureDialog?.occurredAt"><strong>时间：</strong>{{ new Date(failureDialog.occurredAt).toLocaleString() }}</p>
      <AppButton variant="secondary" @click="failureDialog = null">关闭</AppButton>
    </dialog>
  </section>
</template>

<style scoped>
.tasks-view { display: grid; gap: var(--space-3); }
.tasks-header { display: flex; justify-content: space-between; align-items: end; gap: var(--space-2); }
.heading h2 { margin: 0; font-size: var(--text-lg); }
.summary { margin: 2px 0 0; color: var(--color-text-muted); font-size: 12px; }

.filters-row { display: flex; align-items: end; gap: var(--space-2); flex-wrap: wrap; }
.field-inline { display: grid; gap: 4px; min-width: 150px; }
.field-inline.grow { min-width: 280px; }
.field-inline label { color: var(--color-text-muted); font-size: 12px; }
.filter-button--active {
  border-color: color-mix(in srgb, var(--color-warning) 45%, var(--color-border));
  background: color-mix(in srgb, var(--color-warning) 10%, var(--color-surface));
}
select, input {
  min-width: 0;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: 7px 10px;
  background: var(--color-surface);
  color: var(--color-text);
}

.reconnect-banner,
.queue-banner {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  border-radius: var(--radius-md);
  padding: var(--space-2) var(--space-3);
}
.reconnect-banner {
  border: 1px solid color-mix(in srgb, var(--color-warning) 45%, var(--color-border));
  background: color-mix(in srgb, var(--color-warning) 12%, var(--color-surface));
}
.queue-banner {
  border: 1px solid color-mix(in srgb, var(--color-info) 40%, var(--color-border));
  background: color-mix(in srgb, var(--color-info) 10%, var(--color-surface));
}
.spinner {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid color-mix(in srgb, var(--color-warning) 35%, var(--color-border));
  border-top-color: var(--color-warning);
  animation: spin 1s linear infinite;
}
@keyframes spin { from { transform: rotate(0deg);} to { transform: rotate(360deg);} }

.task-grid { display: grid; gap: var(--space-2); }
.task-card {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: var(--space-2);
  align-items: start;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  padding: var(--space-2);
  background: var(--color-surface);
}
.task-card--warn {
  border-color: color-mix(in srgb, var(--color-danger) 45%, var(--color-border));
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-danger) 28%, transparent);
}

.task-card--duplicate {
  border-color: color-mix(in srgb, var(--color-warning) 45%, var(--color-border));
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-warning) 24%, transparent);
}

.thumb-wrap { position: relative; }
.thumb {
  width: 132px;
  height: 92px;
  object-fit: cover;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
}
.hover-preview {
  display: none;
  position: absolute;
  left: calc(100% + 10px);
  top: 0;
  z-index: 20;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface);
  box-shadow: var(--shadow-md);
  padding: 4px;
}
.hover-preview img {
  width: 380px;
  max-height: 70vh;
  object-fit: contain;
  display: block;
}
.thumb-wrap:hover .hover-preview { display: block; }

.task-main { display: grid; gap: 6px; min-width: 0; }
.task-main-head { display: flex; justify-content: space-between; align-items: start; gap: 6px; }
.task-main-head h3 { margin: 0; font-size: var(--text-base); }
.award-line { margin: 0; color: var(--color-text-muted); font-size: var(--text-sm); }
.badge-row { display: flex; flex-wrap: wrap; gap: 6px; }

.meta-row { margin: 0; display: flex; flex-wrap: wrap; gap: 8px 14px; color: var(--color-text-muted); font-size: 12px; }
.meta-row.major { color: var(--color-text); font-size: 13px; }
.queue-hint { margin: 0; color: var(--color-info); font-size: 12px; }
.duplicate-hint { margin: 0; color: var(--color-warning); font-size: 12px; }

.task-actions { display: grid; gap: 6px; justify-items: end; }
.inline-actions { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
.task-actions :deep(button) { min-width: 110px; }
.hint-link { color: var(--color-warning); font-size: 12px; max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.empty-text { color: var(--color-text-muted); }
.error-text { color: var(--color-danger); }
.failure-dialog { border: 1px solid var(--color-border); border-radius: var(--radius-md); padding: var(--space-4); background: var(--color-surface); }

@media (max-width: 1280px) {
  .task-card { grid-template-columns: 1fr; }
  .hover-preview { left: 0; top: calc(100% + 8px); }
  .task-actions { justify-items: start; }
  .inline-actions { justify-content: flex-start; }
}
</style>
