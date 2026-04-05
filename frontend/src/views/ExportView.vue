<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import AppButton from "../components/AppButton.vue";
import {
  createXlsExport,
  createZipExport,
  fetchUploads,
  type ExportCreateResponse
} from "../api/client";
import type { UploadListItem } from "../types/upload";

const loadingOverview = ref(false);
const exportingZip = ref(false);
const errorText = ref("");
const noticeText = ref("");
const zipResult = ref<ExportCreateResponse | null>(null);
const uploads = ref<UploadListItem[]>([]);
const selectedIds = ref<Set<string>>(new Set());
const exportImageSource = ref<"original" | "normalized">("original");
const includeSummaryXlsx = ref(false);

let refreshTimer: ReturnType<typeof setInterval> | null = null;

const exportableRows = computed(() => {
  return uploads.value
    .filter(
      (row) =>
        row.status !== "deleted" &&
        (row.status === "reviewed_confirmed" || row.status === "reviewed_corrected")
    )
    .sort((a, b) => Date.parse(b.uploadedAt) - Date.parse(a.uploadedAt));
});

const totalImagesCount = computed(() => uploads.value.filter((row) => row.status !== "deleted").length);

const selectedRows = computed(() => {
  const selected = selectedIds.value;
  return exportableRows.value.filter((row) => selected.has(row.certificateId));
});

const selectedCount = computed(() => selectedRows.value.length);

const uniqueStudentsCount = computed(() => {
  const set = new Set<string>();
  for (const row of selectedRows.value) {
    const name = (row.studentName ?? row.recognizedName ?? "").trim();
    if (name) {
      set.add(name);
    }
  }
  return set.size;
});

const categoryCounts = computed(() => {
  const counts: Record<"身心健康" | "思想品德" | "学业成就" | "艺术素养", number> = {
    身心健康: 0,
    思想品德: 0,
    学业成就: 0,
    艺术素养: 0
  };

  for (const row of selectedRows.value) {
    const category = row.awardCategory;
    if (category && category in counts) {
      counts[category] += 1;
    } else {
      counts.学业成就 += 1;
    }
  }

  return counts;
});

const isAllSelected = computed(() => {
  if (exportableRows.value.length === 0) {
    return false;
  }

  return selectedCount.value === exportableRows.value.length;
});

const normalizeSelection = (): void => {
  const allowedIds = new Set(exportableRows.value.map((row) => row.certificateId));
  const normalized = new Set<string>();
  for (const id of selectedIds.value) {
    if (allowedIds.has(id)) {
      normalized.add(id);
    }
  }
  selectedIds.value = normalized;
};

const selectAll = (): void => {
  selectedIds.value = new Set(exportableRows.value.map((row) => row.certificateId));
};

const clearSelection = (): void => {
  selectedIds.value = new Set();
};

const toggleSelection = (certificateId: string, checked: boolean): void => {
  const next = new Set(selectedIds.value);
  if (checked) {
    next.add(certificateId);
  } else {
    next.delete(certificateId);
  }
  selectedIds.value = next;
};

const onSelectionChange = (certificateId: string, event: Event): void => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) {
    return;
  }

  toggleSelection(certificateId, target.checked);
};

const loadOverview = async (silent = false): Promise<void> => {
  if (!silent) {
    loadingOverview.value = true;
  }
  errorText.value = "";

  try {
    uploads.value = await fetchUploads(300);
    if (selectedIds.value.size === 0) {
      selectAll();
    } else {
      normalizeSelection();
    }
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : "加载导出概览失败";
  } finally {
    if (!silent) {
      loadingOverview.value = false;
    }
  }
};

const runUnifiedZipExport = async (): Promise<void> => {
  if (selectedCount.value === 0) {
    errorText.value = "请至少选择一张奖状后再导出";
    return;
  }

  exportingZip.value = true;
  errorText.value = "";
  noticeText.value = "";
  try {
    const selectedCertificateIds = selectedRows.value.map((row) => row.certificateId);
    const xlsBatch = await createXlsExport(selectedCertificateIds);
    zipResult.value = await createZipExport(
      xlsBatch.exportBatchId,
      exportImageSource.value,
      includeSummaryXlsx.value
    );
    noticeText.value = includeSummaryXlsx.value
      ? "导出完成：ZIP 已包含四类文件夹、四份分类 XLS，并附加统计总览 xlsx。"
      : "导出完成：ZIP 已包含四类文件夹中的图片与四份分类 XLS。";
    await loadOverview(true);
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : "导出 ZIP 失败";
  } finally {
    exportingZip.value = false;
  }
};

onMounted(() => {
  void loadOverview();
  refreshTimer = setInterval(() => {
    void loadOverview(true);
  }, 5000);
});

onBeforeUnmount(() => {
  if (refreshTimer) {
    clearInterval(refreshTimer);
  }
});
</script>

<template>
  <section class="export-view">
    <header class="header">
      <div>
        <h2>统一导出 ZIP</h2>
        <p>默认全选可导出奖状。ZIP 内自动按四类生成图片文件夹，并附带四份分类 XLS。</p>
      </div>

      <div class="header-actions">
        <AppButton variant="secondary" :disabled="loadingOverview" @click="loadOverview()">
          {{ loadingOverview ? "刷新中..." : "刷新列表" }}
        </AppButton>
      </div>
    </header>

    <p v-if="errorText" class="error-text">{{ errorText }}</p>
    <p v-if="noticeText" class="notice-text">{{ noticeText }}</p>

    <section class="overview" data-testid="export-overview">
      <article class="overview-card">
        <h3>图片总量</h3>
        <p class="metric">{{ totalImagesCount }}</p>
      </article>
      <article class="overview-card">
        <h3>可导出奖状</h3>
        <p class="metric">{{ exportableRows.length }}</p>
      </article>
      <article class="overview-card">
        <h3>当前已选择</h3>
        <p class="metric">{{ selectedCount }}</p>
      </article>
      <article class="overview-card">
        <h3>涉及学生</h3>
        <p class="metric">{{ uniqueStudentsCount }}</p>
      </article>
    </section>

    <section class="category-grid">
      <article class="category-card"><h4>身心健康</h4><p>{{ categoryCounts.身心健康 }}</p></article>
      <article class="category-card"><h4>思想品德</h4><p>{{ categoryCounts.思想品德 }}</p></article>
      <article class="category-card"><h4>学业成就</h4><p>{{ categoryCounts.学业成就 }}</p></article>
      <article class="category-card"><h4>艺术素养</h4><p>{{ categoryCounts.艺术素养 }}</p></article>
    </section>

    <section class="selection-toolbar">
      <label class="radio-option">
        <input type="radio" value="original" v-model="exportImageSource" />
        导出原图
      </label>
      <label class="radio-option">
        <input type="radio" value="normalized" v-model="exportImageSource" />
        导出归一压缩图（JPG）
      </label>
      <label class="radio-option">
        <input type="checkbox" v-model="includeSummaryXlsx" />
        额外生成统计总览 xlsx（2工作簿）
      </label>
      <AppButton variant="secondary" :disabled="isAllSelected" @click="selectAll">全选</AppButton>
      <AppButton variant="secondary" :disabled="selectedCount === 0" @click="clearSelection">清空选择</AppButton>
      <AppButton variant="primary" :disabled="exportingZip || selectedCount === 0" @click="runUnifiedZipExport">
        {{ exportingZip ? "导出中..." : "一键导出 ZIP（图片+四份XLS）" }}
      </AppButton>
    </section>

    <section class="preview-list" data-testid="export-quick-preview">
      <table class="preview-table">
        <thead>
          <tr>
            <th>选择</th>
            <th>姓名</th>
            <th>奖状</th>
            <th>时间</th>
            <th>类别</th>
            <th>级别</th>
            <th>地域</th>
            <th>颁奖单位</th>
            <th>原图大小</th>
            <th>识别图大小</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in exportableRows" :key="row.certificateId" class="preview-row">
            <td>
              <label class="check">
                <input
                  type="checkbox"
                  :checked="selectedIds.has(row.certificateId)"
                  @change="onSelectionChange(row.certificateId, $event)"
                />
              </label>
            </td>
            <td>{{ row.studentName || row.recognizedName || "待识别" }}</td>
            <td>{{ row.awardName || "待识别" }}</td>
            <td>{{ row.awardDateText || "待识别" }}</td>
            <td>{{ row.awardCategory || "学业成就(默认)" }}</td>
            <td>{{ row.awardLevel || "待识别" }}</td>
            <td>{{ row.regionLevel || "待识别" }}</td>
            <td>{{ row.awardingOrg || "待识别" }}</td>
            <td>{{ row.originalFileSizeBytes ? `${(row.originalFileSizeBytes / 1024).toFixed(1)} KB` : "--" }}</td>
            <td>{{ row.processedFileSizeBytes ? `${(row.processedFileSizeBytes / 1024).toFixed(1)} KB` : "--" }}</td>
          </tr>
        </tbody>
      </table>
    </section>

    <article v-if="zipResult" class="result-card">
      <h3>ZIP 导出结果</h3>
      <p>Batch: {{ zipResult.exportBatchId }}</p>
      <p>ZIP 条目数：{{ zipResult.entryCount ?? 0 }}</p>
      <p>结构：四类图片文件夹 + 四份分类 XLS</p>
      <a :href="zipResult.downloadPath" target="_blank" rel="noopener">下载 ZIP</a>
    </article>
  </section>
</template>

<style scoped>
.export-view { display: grid; gap: var(--space-3); }
.header { display: flex; justify-content: space-between; gap: var(--space-3); align-items: start; }
.header h2 { margin: 0; }
.header p { margin: var(--space-1) 0 0; color: var(--color-text-muted); }
.header-actions { display: flex; gap: var(--space-2); flex-wrap: wrap; }

.overview,
.category-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--space-2); }
.overview-card,
.category-card,
.result-card { border: 1px solid var(--color-border); border-radius: var(--radius-md); padding: var(--space-3); background: var(--color-surface); }
.metric { margin: var(--space-2) 0 0; font-size: var(--text-xl); font-weight: 700; }
.category-card h4 { margin: 0; font-size: var(--text-sm); color: var(--color-text-muted); }
.category-card p { margin: var(--space-1) 0 0; font-size: var(--text-lg); font-weight: 700; }

.selection-toolbar { display: flex; gap: var(--space-2); flex-wrap: wrap; align-items: center; }
.radio-option {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: 4px 8px;
  color: var(--color-text-muted);
  background: var(--color-surface);
}

.preview-list {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  overflow: auto;
}

.preview-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-sm);
}

.preview-table th,
.preview-table td {
  border-bottom: 1px solid var(--color-border);
  padding: 8px 10px;
  white-space: nowrap;
  text-align: left;
}

.preview-table thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--color-surface-2, var(--color-surface));
  color: var(--color-text-muted);
  font-weight: 600;
}

.preview-table tbody tr:last-child td {
  border-bottom: none;
}

.check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.error-text { color: var(--color-danger); }
.notice-text { color: var(--color-success); }

@media (max-width: 980px) {
  .header { flex-direction: column; }
  .overview,
  .category-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .preview-table {
    min-width: 980px;
  }
}

@media (max-width: 560px) {
  .overview,
  .category-grid { grid-template-columns: 1fr; }
}
</style>
