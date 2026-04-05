<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import AppButton from "../components/AppButton.vue";
import {
  fetchCertificate,
  fetchUploads,
  rerecognizeCertificate,
  thumbnailUrl,
  transitionCertificate,
  updateCertificateReview
} from "../api/client";
import type { AwardCategory, CertificateDetail, ReviewUpdatePayload, UploadListItem } from "../types/upload";
import { certificateStatusLabel } from "../utils/status-labels";

type ReviewFormState = ReviewUpdatePayload;

const route = useRoute();
const router = useRouter();

const loading = ref(false);
const busy = ref(false);
const regenerating = ref(false);
const errorText = ref("");
const noticeText = ref("");
const detail = ref<CertificateDetail | null>(null);
const chain = ref<UploadListItem[]>([]);
const navigationScope = ref<"all" | "pending_only">("pending_only");
const zoom = ref(1);
const panX = ref(0);
const panY = ref(0);
const isPanning = ref(false);
const dragStartX = ref(0);
const dragStartY = ref(0);
const dragOriginX = ref(0);
const dragOriginY = ref(0);

const form = reactive<ReviewFormState>({
  studentName: "",
  studentUser: "",
  studentClass: "",
  awardName: "",
  awardDateText: "",
  awardDatePrecision: "day",
  regionLevel: "",
  awardLevel: "",
  awardCategory: "学业成就",
  awardingOrg: "",
  recordContent: ""
});

const AWARD_CATEGORY_OPTIONS: AwardCategory[] = ["身心健康", "思想品德", "学业成就", "艺术素养"];
const REGION_LEVEL_OPTIONS = ["校级", "区县级", "地市级", "自治区级", "国家级及以上"] as const;
const AWARD_LEVEL_OPTIONS = ["特等奖", "一等奖", "二等奖", "三等奖", "其他奖项", "荣誉称号"] as const;
const REVIEWED_STATUSES = new Set(["reviewed_confirmed", "reviewed_corrected"]);

const resolveRegionLevel = (value: string | null | undefined): string => {
  const normalized = (value ?? "").trim();
  return REGION_LEVEL_OPTIONS.includes(normalized as (typeof REGION_LEVEL_OPTIONS)[number])
    ? normalized
    : "校级";
};

const resolveAwardLevel = (value: string | null | undefined): string => {
  const normalized = (value ?? "").trim();
  return AWARD_LEVEL_OPTIONS.includes(normalized as (typeof AWARD_LEVEL_OPTIONS)[number])
    ? normalized
    : "荣誉称号";
};

const baseline = ref<string>("");
const REGEN_POLL_MS = 2000;
const REGEN_WAITING_STATUSES = new Set(["queued", "preprocessing", "recognizing"]);
const REGEN_DONE_STATUSES = new Set(["needs_review", "failed", "reviewed_confirmed", "reviewed_corrected"]);
let regenPollTimer: ReturnType<typeof setTimeout> | null = null;

const currentId = computed(() => String(route.params.id ?? ""));
const filterStatus = computed(() => {
  const status = route.query.status;
  return typeof status === "string" ? status : "all";
});

const displayStatus = computed(() => {
  if (!detail.value) {
    return "";
  }
  return certificateStatusLabel(detail.value.status);
});

const displayFilterStatus = computed(() => {
  return filterStatus.value === "all" ? "全部" : certificateStatusLabel(filterStatus.value);
});

const serializedForm = computed(() => JSON.stringify(form));
const isDirty = computed(() => baseline.value.length > 0 && baseline.value !== serializedForm.value);

const currentIndex = computed(() => chain.value.findIndex((item) => item.certificateId === currentId.value));
const hasPrev = computed(() => currentIndex.value > 0);
const hasNext = computed(() => currentIndex.value >= 0 && currentIndex.value < chain.value.length - 1);

const imageUrl = computed(() => {
  if (!detail.value) {
    return "";
  }

  return thumbnailUrl(detail.value.id);
});

const imageTransform = computed(() => `translate(${panX.value}px, ${panY.value}px) scale(${zoom.value})`);

const formatBytes = (bytes: number | null): string => {
  if (!bytes || bytes <= 0) {
    return "--";
  }

  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const formatDuration = (milliseconds: number | null): string => {
  if (!milliseconds || milliseconds <= 0) {
    return "--";
  }

  const totalSeconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const hours = Math.floor(minutes / 60);
  if (hours > 0) {
    return `${hours}h ${minutes % 60}m ${seconds}s`;
  }
  return `${minutes}m ${seconds}s`;
};

const compressionRate = computed(() => {
  const target = detail.value;
  if (!target?.originalFileSizeBytes || !target.processedFileSizeBytes) {
    return "--";
  }

  const rate = ((target.originalFileSizeBytes - target.processedFileSizeBytes) / target.originalFileSizeBytes) * 100;
  return `${rate.toFixed(1)}%`;
});

const missingRequiredFields = computed(() => {
  const missing: string[] = [];

  if (!form.studentName.trim()) {
    missing.push("学生姓名");
  }
  if (!form.studentUser.trim()) {
    missing.push("账号");
  }
  if (!form.studentClass.trim()) {
    missing.push("班级");
  }
  if (!form.awardName.trim()) {
    missing.push("获奖项目名称");
  }
  if (!form.awardDateText.trim()) {
    missing.push("获奖时间");
  }
  if (!form.regionLevel.trim()) {
    missing.push("地域级别");
  }
  if (!form.awardLevel.trim()) {
    missing.push("获奖级别");
  }
  if (!form.awardCategory.trim()) {
    missing.push("奖状类别");
  }
  if (!form.awardingOrg.trim()) {
    missing.push("颁奖单位");
  }

  return missing;
});

const applyDetailToForm = (nextDetail: CertificateDetail): void => {
  form.studentName = nextDetail.studentSnapshot?.name ?? nextDetail.currentRecognition?.recognizedName ?? "";
  form.studentUser = nextDetail.studentSnapshot?.user ?? "";
  form.studentClass = nextDetail.studentSnapshot?.class ?? "";
  form.awardName = nextDetail.currentRecognition?.awardName ?? "";
  form.awardDateText = nextDetail.currentRecognition?.awardDateText ?? "";
  form.awardDatePrecision = nextDetail.currentRecognition?.awardDatePrecision ?? "day";
  form.regionLevel = resolveRegionLevel(nextDetail.currentRecognition?.regionLevel);
  form.awardLevel = resolveAwardLevel(nextDetail.currentRecognition?.awardLevel);
  form.awardCategory = nextDetail.currentRecognition?.awardCategory ?? "学业成就";
  form.awardingOrg = nextDetail.currentRecognition?.awardingOrg ?? "";
  form.recordContent = nextDetail.currentRecognition?.recordContent ?? "";
  baseline.value = JSON.stringify(form);
};

const loadChain = async (): Promise<void> => {
  const uploads = await fetchUploads(300);
  const ordered = [...uploads].sort((a, b) => Date.parse(b.uploadedAt) - Date.parse(a.uploadedAt));
  const filteredByStatus = ordered.filter((item) => {
    if (item.status === "deleted") {
      return false;
    }

    if (filterStatus.value === "all") {
      return true;
    }

    return item.status === filterStatus.value;
  });

  chain.value = filteredByStatus.filter((item) => {
    if (navigationScope.value !== "pending_only") {
      return true;
    }

    if (item.certificateId === currentId.value) {
      return true;
    }

    return !REVIEWED_STATUSES.has(item.status);
  });
};

const loadDetail = async (certificateId: string): Promise<void> => {
  detail.value = await fetchCertificate(certificateId);
  applyDetailToForm(detail.value);
};

const loadPage = async (): Promise<void> => {
  if (regenPollTimer) {
    clearTimeout(regenPollTimer);
    regenPollTimer = null;
  }
  regenerating.value = false;
  loading.value = true;
  errorText.value = "";
  noticeText.value = "";
  zoom.value = 1;
  panX.value = 0;
  panY.value = 0;
  try {
    await loadChain();
    await loadDetail(currentId.value);
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : "加载复核记录失败";
  } finally {
    loading.value = false;
  }
};

const stopRegenerationPolling = (): void => {
  if (regenPollTimer) {
    clearTimeout(regenPollTimer);
    regenPollTimer = null;
  }
  regenerating.value = false;
};

const scheduleRegenerationPolling = (certificateId: string): void => {
  if (regenPollTimer) {
    clearTimeout(regenPollTimer);
  }

  regenPollTimer = setTimeout(() => {
    void pollRegenerationResult(certificateId);
  }, REGEN_POLL_MS);
};

const pollRegenerationResult = async (certificateId: string): Promise<void> => {
  if (!regenerating.value) {
    return;
  }

  if (currentId.value !== certificateId) {
    stopRegenerationPolling();
    return;
  }

  try {
    const latest = await fetchCertificate(certificateId);
    detail.value = latest;

    if (REGEN_WAITING_STATUSES.has(latest.status)) {
      scheduleRegenerationPolling(certificateId);
      return;
    }

    if (REGEN_DONE_STATUSES.has(latest.status)) {
      applyDetailToForm(latest);
      await loadChain();
      stopRegenerationPolling();
      noticeText.value = "重新生成已完成，结果已自动填充到复核表单";
      return;
    }

    stopRegenerationPolling();
  } catch (error) {
    stopRegenerationPolling();
    errorText.value = error instanceof Error ? error.message : "轮询重新生成结果失败";
  }
};

const startPan = (event: PointerEvent): void => {
  if (!detail.value) {
    return;
  }

  if (event.button !== 0 && event.button !== 2) {
    return;
  }

  isPanning.value = true;
  dragStartX.value = event.clientX;
  dragStartY.value = event.clientY;
  dragOriginX.value = panX.value;
  dragOriginY.value = panY.value;
  if (event.currentTarget instanceof HTMLElement) {
    event.currentTarget.setPointerCapture(event.pointerId);
  }
};

const movePan = (event: PointerEvent): void => {
  if (!isPanning.value) {
    return;
  }

  panX.value = dragOriginX.value + (event.clientX - dragStartX.value);
  panY.value = dragOriginY.value + (event.clientY - dragStartY.value);
};

const endPan = (): void => {
  isPanning.value = false;
};

const handleWheelZoom = (event: WheelEvent): void => {
  event.preventDefault();
  const delta = event.deltaY > 0 ? -0.08 : 0.08;
  zoom.value = Math.min(3, Math.max(0.4, zoom.value + delta));
};

const ensureUnsavedConfirmed = (): boolean => {
  if (!isDirty.value) {
    return true;
  }

  return window.confirm("当前有未保存修改，确认放弃并切换记录吗？");
};

const navigateToIndex = async (targetIndex: number): Promise<void> => {
  if (targetIndex < 0 || targetIndex >= chain.value.length) {
    return;
  }

  const nextId = chain.value[targetIndex]?.certificateId;
  if (!nextId || nextId === currentId.value) {
    return;
  }

  await router.push({
    name: "review-entry",
    params: { id: nextId },
    query: { status: filterStatus.value }
  });
};

const goPrev = async (): Promise<void> => {
  if (!ensureUnsavedConfirmed()) {
    return;
  }

  await navigateToIndex(currentIndex.value - 1);
};

const goNext = async (): Promise<void> => {
  if (!ensureUnsavedConfirmed()) {
    return;
  }

  await navigateToIndex(currentIndex.value + 1);
};

const saveReview = async (): Promise<void> => {
  if (!detail.value) {
    return;
  }

  const indexBefore = currentIndex.value;
  busy.value = true;
  errorText.value = "";
  noticeText.value = "";
  try {
    const nextDetail = await updateCertificateReview(detail.value.id, { ...form });
    detail.value = nextDetail;
    baseline.value = JSON.stringify(form);
    noticeText.value = "保存成功，状态已更新为 reviewed_corrected";
    await loadChain();

    if (navigationScope.value === "pending_only") {
      if (chain.value.length === 0) {
        await router.push({ path: "/tasks" });
        return;
      }

      const targetIndex = Math.min(Math.max(indexBefore, 0), chain.value.length - 1);
      await navigateToIndex(targetIndex);
    }
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : "保存失败";
  } finally {
    busy.value = false;
  }
};

const markCorrect = async (): Promise<void> => {
  if (!detail.value) {
    return;
  }

  if (!ensureUnsavedConfirmed()) {
    return;
  }

  busy.value = true;
  errorText.value = "";
  noticeText.value = "";
  try {
    const indexBefore = currentIndex.value;
    await transitionCertificate(detail.value.id, "reviewed_confirmed");
    await loadChain();
    noticeText.value = "已标记正确，正在进入下一张";

    if (chain.value.length === 0) {
      await router.push({ path: "/tasks" });
      return;
    }

    const indexAfter = chain.value.findIndex((item) => item.certificateId === detail.value?.id);
    if (indexAfter >= 0) {
      const targetIndex = indexAfter + 1 < chain.value.length ? indexAfter + 1 : indexAfter;
      await navigateToIndex(targetIndex);
      return;
    }

    const targetIndex = Math.min(Math.max(indexBefore, 0), chain.value.length - 1);
    await navigateToIndex(targetIndex);
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : "标记正确失败";
  } finally {
    busy.value = false;
  }
};

const softDelete = async (): Promise<void> => {
  if (!detail.value) {
    return;
  }

  if (!ensureUnsavedConfirmed()) {
    return;
  }

  busy.value = true;
  errorText.value = "";
  noticeText.value = "";
  try {
    const current = detail.value.id;
    const indexBefore = currentIndex.value;
    await transitionCertificate(current, "deleted");
    chain.value = chain.value.filter((item) => item.certificateId !== current);
    noticeText.value = "记录已软删除并移出当前导航链";

    if (chain.value.length === 0) {
      await router.push({ path: "/tasks" });
      return;
    }

    const nextIndex = Math.min(indexBefore, chain.value.length - 1);
    await navigateToIndex(nextIndex);
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : "删除失败";
  } finally {
    busy.value = false;
  }
};

const rerecognize = async (): Promise<void> => {
  if (!detail.value) {
    return;
  }

  const certificateId = detail.value.id;
  busy.value = true;
  errorText.value = "";
  noticeText.value = "";
  try {
    if (isDirty.value) {
      const saved = await updateCertificateReview(certificateId, { ...form });
      detail.value = saved;
      baseline.value = JSON.stringify(form);
    }

    const result = await rerecognizeCertificate(certificateId);
    const latest = await fetchCertificate(certificateId);
    detail.value = latest;
    await loadChain();

    regenerating.value = REGEN_WAITING_STATUSES.has(latest.status) || Boolean(result.inProgress);
    noticeText.value = result.inProgress
      ? "当前识别任务仍在进行中，已开始自动轮询并在完成后回填结果"
      : result.message?.trim() || "已提交重新识别，正在自动轮询结果";

    if (regenerating.value) {
      scheduleRegenerationPolling(certificateId);
    } else {
      applyDetailToForm(latest);
    }
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : "重新识别失败";
  } finally {
    busy.value = false;
  }
};

watch(
  () => [route.params.id, route.query.status],
  () => {
    void loadPage();
  },
  { immediate: true }
);

watch(
  () => navigationScope.value,
  () => {
    void loadChain();
  }
);

onBeforeUnmount(() => {
  stopRegenerationPolling();
});
</script>

<template>
  <section class="review-page" data-testid="review-page">
    <header class="top-info-bar">
      <div class="top-left">
        <h2>审校页</h2>
        <p v-if="detail" class="dense-meta">任务：{{ detail.id }} ｜ 状态：{{ displayStatus }} ｜ 筛选：{{ displayFilterStatus }}</p>
        <p v-if="detail" class="dense-meta secondary">
          原图 {{ formatBytes(detail.originalFileSizeBytes) }} ｜ 识别图 {{ formatBytes(detail.processedFileSizeBytes) }} ｜ 压缩率 {{ compressionRate }} ｜ 识别耗时 {{ formatDuration(detail.latestElapsedMs) }}
        </p>
      </div>

      <div class="top-tools" v-if="detail">
        <div class="scope-toggle" data-testid="review-navigation-scope">
          <label>
            <input v-model="navigationScope" type="radio" value="pending_only" />
            仅待复核（跳过已复核）
          </label>
          <label>
            <input v-model="navigationScope" type="radio" value="all" />
            全部记录
          </label>
        </div>

        <div class="zoom-controls">
          <AppButton variant="secondary" :disabled="zoom <= 0.4" @click="zoom = Math.max(0.4, zoom - 0.1)">缩小</AppButton>
          <span>{{ Math.round(zoom * 100) }}%</span>
          <AppButton variant="secondary" :disabled="zoom >= 3" @click="zoom = Math.min(3, zoom + 0.1)">放大</AppButton>
          <AppButton variant="secondary" :disabled="zoom === 1 && panX === 0 && panY === 0" @click="zoom = 1; panX = 0; panY = 0">重置视图</AppButton>
        </div>

        <div class="action-controls" data-testid="review-fixed-actions">
          <AppButton variant="secondary" :disabled="busy || !hasPrev" @click="goPrev">上一张</AppButton>
          <AppButton variant="secondary" :disabled="busy || !hasNext" @click="goNext">下一张</AppButton>
          <AppButton variant="danger" :disabled="busy" @click="softDelete">删除</AppButton>
          <AppButton variant="primary" :disabled="busy" @click="markCorrect">标记正确</AppButton>
          <AppButton variant="secondary" :disabled="busy || regenerating" @click="rerecognize">{{ regenerating ? "重新生成中..." : "重新识别" }}</AppButton>
          <AppButton variant="primary" :disabled="busy || !isDirty" @click="saveReview">保存修改</AppButton>
        </div>
      </div>
    </header>

    <p v-if="loading">正在加载审校记录...</p>
    <p v-if="regenerating" class="polling-text" data-testid="review-rerecognize-polling">正在根据你的修正重新生成，系统会自动轮询并在完成后回填表单...</p>
    <p v-if="errorText" class="error-text">{{ errorText }}</p>
    <p v-if="noticeText" class="notice-text">{{ noticeText }}</p>

    <div v-if="detail && !loading" class="review-layout">
      <section class="image-zone">
        <div class="image-stage"
          data-testid="review-image-stage"
          @pointerdown="startPan"
          @pointermove="movePan"
          @pointerup="endPan"
          @pointercancel="endPan"
          @pointerleave="endPan"
          @wheel="handleWheelZoom"
          @contextmenu.prevent
        >
          <img
            :src="imageUrl"
            alt="审校主图"
            :style="{ transform: imageTransform }"
            :class="{ dragging: isPanning }"
            :draggable="false"
            @dragstart.prevent
            data-testid="review-main-image"
          />
        </div>
      </section>

      <section class="field-editor">
        <div v-if="missingRequiredFields.length > 0" class="missing-panel" data-testid="review-missing-required-fields">
          <strong>缺失必填字段（标记正确前需补齐）</strong>
          <p>{{ missingRequiredFields.join("、") }}</p>
          <p class="missing-tip">说明：内容字段可留空；获奖项目名称为必填。</p>
        </div>

        <label>
          学生姓名
          <input v-model="form.studentName" data-testid="review-student-name" />
        </label>
        <label>
          账号
          <input v-model="form.studentUser" />
        </label>
        <label>
          班级
          <input v-model="form.studentClass" />
        </label>
        <label>
          获奖项目名称
          <input v-model="form.awardName" />
        </label>
        <label>
          获奖时间
          <input v-model="form.awardDateText" />
        </label>
        <label>
          地域级别
          <select v-model="form.regionLevel" data-testid="review-region-level">
            <option v-for="option in REGION_LEVEL_OPTIONS" :key="option" :value="option">{{ option }}</option>
          </select>
        </label>
        <label>
          获奖级别
          <select v-model="form.awardLevel" data-testid="review-award-level">
            <option v-for="option in AWARD_LEVEL_OPTIONS" :key="option" :value="option">{{ option }}</option>
          </select>
        </label>
        <label>
          奖状类别（请核对）
          <select v-model="form.awardCategory" data-testid="review-award-category">
            <option v-for="option in AWARD_CATEGORY_OPTIONS" :key="option" :value="option">{{ option }}</option>
          </select>
        </label>
        <label>
          颁奖单位
          <input v-model="form.awardingOrg" />
        </label>
        <label>
          内容
          <textarea v-model="form.recordContent" rows="4" />
        </label>
      </section>
    </div>

    <section v-if="detail && !loading" class="bottom-status" data-testid="review-bottom-actions">
      <p :class="isDirty ? 'dirty-hint' : 'clean-hint'">
        {{ isDirty ? "有未保存修改（请在顶部点击保存）" : "已保存" }}
      </p>
    </section>
  </section>
</template>

<style scoped>
.review-page {
  display: grid;
  gap: var(--space-3);
  min-height: calc(100vh - var(--space-4));
}

.top-info-bar {
  position: sticky;
  top: 0;
  z-index: 8;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--color-surface) 95%, var(--color-surface-muted));
  box-shadow: var(--shadow-sm);
}

.top-left {
  min-width: 0;
}

.top-info-bar h2 {
  margin: 0;
  font-size: var(--text-base);
  font-family: var(--font-family-base);
}

.dense-meta {
  margin: 0;
  font-size: 12px;
  color: var(--color-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dense-meta.secondary {
  font-size: 11px;
}

.top-tools {
  display: grid;
  gap: var(--space-1);
  justify-items: end;
}

.scope-toggle {
  display: flex;
  gap: var(--space-2);
  align-items: center;
  justify-content: flex-end;
  font-size: 12px;
  color: var(--color-text-muted);
}

.scope-toggle label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.zoom-controls,
.action-controls {
  display: flex;
  gap: var(--space-1);
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.review-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.9fr) minmax(360px, 1fr);
  gap: var(--space-3);
  align-items: start;
  min-height: calc(100vh - 170px);
}

.image-zone,
.field-editor {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  box-shadow: var(--shadow-sm);
}

.image-zone {
  display: grid;
  padding: var(--space-2);
}

.image-stage {
  min-height: calc(100vh - 210px);
  max-height: calc(100vh - 210px);
  overflow: auto;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-surface-muted);
  padding: var(--space-2);
  display: grid;
  place-items: center;
  cursor: grab;
  touch-action: none;
}

.image-stage img {
  transform-origin: center center;
  width: min(100%, 960px);
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  transition: transform 120ms ease;
}

.image-stage img.dragging {
  transition: none;
}

.image-stage:active {
  cursor: grabbing;
}

.field-editor {
  display: grid;
  gap: var(--space-2);
  padding: var(--space-3);
  max-height: calc(100vh - 210px);
  overflow: auto;
}

.missing-panel {
  border: 1px solid color-mix(in srgb, var(--color-danger) 45%, var(--color-border));
  background: color-mix(in srgb, var(--color-danger) 8%, var(--color-surface));
  border-radius: var(--radius-sm);
  padding: var(--space-2) var(--space-3);
  display: grid;
  gap: 4px;
}

.missing-panel strong {
  color: var(--color-danger);
  font-size: var(--text-sm);
}

.missing-panel p {
  margin: 0;
  font-size: 12px;
  color: var(--color-text-muted);
}

.missing-panel .missing-tip {
  color: var(--color-danger);
}

.field-editor label {
  display: grid;
  gap: var(--space-1);
  font-size: var(--text-sm);
  color: var(--color-text-muted);
}

.field-editor input,
.field-editor textarea,
.field-editor select {
  width: 100%;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: var(--space-2) var(--space-3);
  font-size: var(--text-sm);
  font-family: var(--font-family-ui);
  color: var(--color-text);
  background: var(--color-surface);
}

.bottom-status {
  display: flex;
  justify-content: flex-end;
  padding: 0 var(--space-1);
}

.dirty-hint {
  color: var(--color-danger);
}

.clean-hint {
  color: var(--color-success);
}

.error-text {
  color: var(--color-danger);
}

.notice-text {
  color: var(--color-success);
}

.polling-text {
  color: var(--color-info);
}

@media (max-width: 1024px) {
  .top-info-bar {
    align-items: start;
    flex-direction: column;
  }

  .top-tools {
    width: 100%;
    justify-items: start;
  }

  .zoom-controls,
  .action-controls {
    justify-content: flex-start;
  }

  .review-layout {
    grid-template-columns: 1fr;
    min-height: auto;
  }

  .image-stage {
    min-height: 46vh;
    max-height: 60vh;
  }

  .field-editor {
    max-height: none;
  }
}
</style>
