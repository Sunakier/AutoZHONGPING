<script setup lang="ts">
import { computed, ref } from "vue";
import AppButton from "../components/AppButton.vue";
import StatusBadge from "../components/StatusBadge.vue";
import { uploadEndpoint } from "../api/client";
import type { UploadOutcome } from "../types/upload";
import { certificateStatusLabel } from "../utils/status-labels";

type UploadItemState = {
  id: string;
  progress: number;
  state: "waiting" | "uploading" | "success" | "failed" | "skipped";
  certificateId?: string;
  message?: string;
};

const fileInput = ref<HTMLInputElement | null>(null);
const isUploading = ref(false);
const uploadItems = ref<UploadItemState[]>([]);
const dragActive = ref(false);

const hasResults = computed(() => uploadItems.value.length > 0);

const appendFiles = (files: FileList | File[]): void => {
  const selected = Array.from(files);
  for (const file of selected) {
    uploadItems.value.push({
      id: `${file.name}-${file.lastModified}-${Math.random().toString(16).slice(2)}`,
      progress: 0,
      state: "waiting"
    });
  }

  if (selected.length > 0) {
    void uploadFiles(selected);
  }
};

const openFilePicker = (): void => {
  fileInput.value?.click();
};

const onFilePicked = (event: Event): void => {
  const target = event.target as HTMLInputElement;
  if (target.files?.length) {
    appendFiles(target.files);
  }

  target.value = "";
};

const onDrop = (event: DragEvent): void => {
  event.preventDefault();
  dragActive.value = false;
  if (event.dataTransfer?.files?.length) {
    appendFiles(event.dataTransfer.files);
  }
};

const uploadSingleFile = (file: File, item: UploadItemState): Promise<void> => {
  return new Promise((resolve) => {
    const formData = new FormData();
    formData.append("files", file);

    const xhr = new XMLHttpRequest();
    item.state = "uploading";

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) {
        return;
      }

      item.progress = Math.round((event.loaded / event.total) * 100);
    };

    xhr.onerror = () => {
      item.state = "failed";
      item.message = "网络错误，上传失败";
      resolve();
    };

    xhr.onload = () => {
      if (xhr.status !== 201 && xhr.status !== 422) {
        item.state = "failed";
        item.message = `上传失败（HTTP ${xhr.status}）`;
        item.progress = 100;
        resolve();
        return;
      }

      const payload = JSON.parse(xhr.responseText) as {
        uploads?: UploadOutcome[];
        skipped?: UploadOutcome[];
        errors?: UploadOutcome[];
      };
      const success = payload.uploads?.[0];
      const duplicate = payload.skipped?.[0];
      const failure = payload.errors?.[0];

      if (success) {
        item.state = "success";
        item.certificateId = success.certificateId;
      } else if (duplicate) {
        item.state = "skipped";
        item.certificateId = duplicate.certificateId;
        item.message = duplicate.message ?? "重复图片，已跳过";
      } else {
        item.state = "failed";
        item.certificateId = failure?.certificateId;
        item.message = failure?.message ?? "上传或预处理失败";
      }

      item.progress = 100;
      resolve();
    };

    xhr.open("POST", uploadEndpoint);
    xhr.send(formData);
  });
};

const uploadFiles = async (files: File[]): Promise<void> => {
  if (isUploading.value) {
    return;
  }

  isUploading.value = true;
  try {
    const queue = files.map((file, index) => ({ file, item: uploadItems.value[uploadItems.value.length - files.length + index] }));
    for (const { file, item } of queue) {
      if (item) {
        // eslint-disable-next-line no-await-in-loop
        await uploadSingleFile(file, item);
      }
    }
  } finally {
    isUploading.value = false;
  }
};
</script>

<template>
  <section class="upload-view">
    <header class="upload-header">
      <h2>上传奖状图片</h2>
      <p>支持拖拽或多选。每张图将单独显示上传进度与处理结果。</p>
    </header>

    <div
      data-testid="upload-drop-zone"
      class="drop-zone"
      :class="{ 'drop-zone--active': dragActive }"
      @dragover.prevent="dragActive = true"
      @dragleave="dragActive = false"
      @drop="onDrop"
    >
      <p>将图片拖拽到这里，或点击按钮选择多个文件</p>
      <AppButton :disabled="isUploading" data-testid="upload-pick-button" @click="openFilePicker">选择文件</AppButton>
      <input
        ref="fileInput"
        data-testid="upload-file-input"
        class="hidden-input"
        type="file"
        multiple
        accept="image/*"
        @change="onFilePicked"
      />
    </div>

    <section v-if="hasResults" class="results-panel">
      <h3>上传结果</h3>
      <ul class="result-list" data-testid="upload-result-list">
        <li v-for="item in uploadItems" :key="item.id" class="result-item">
          <div class="result-main">
            <strong>识别任务</strong>
            <StatusBadge
              :label="item.state === 'success' ? certificateStatusLabel('queued') : item.state === 'failed' ? certificateStatusLabel('failed') : item.state === 'skipped' ? '已跳过(重复)' : item.state === 'uploading' ? '上传中' : '等待中'"
              :tone="item.state === 'success' ? 'success' : item.state === 'failed' ? 'danger' : item.state === 'skipped' ? 'warning' : 'info'"
            />
          </div>
          <div class="progress-track">
            <div class="progress-value" :style="{ width: `${item.progress}%` }" />
          </div>
          <p v-if="item.message" class="result-message">{{ item.message }}</p>
          <p v-if="item.certificateId" class="result-message">记录ID：{{ item.certificateId }}</p>
        </li>
      </ul>
    </section>
  </section>
</template>

<style scoped>
.upload-view {
  display: grid;
  gap: var(--space-5);
}

.upload-header h2 {
  margin: 0;
  font-size: var(--text-xl);
  font-family: var(--font-family-base);
}

.upload-header p {
  margin: var(--space-2) 0 0;
  color: var(--color-text-muted);
}

.drop-zone {
  border: 2px dashed var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  box-shadow: var(--shadow-sm);
  padding: var(--space-6);
  display: grid;
  gap: var(--space-4);
  justify-items: center;
}

.drop-zone--active {
  border-color: var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 8%, var(--color-surface));
}

.hidden-input {
  display: none;
}

.results-panel {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  padding: var(--space-4);
  box-shadow: var(--shadow-sm);
}

.results-panel h3 {
  margin: 0 0 var(--space-3);
  font-size: var(--text-lg);
}

.result-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: var(--space-3);
}

.result-item {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: var(--space-3);
  background: var(--color-surface-muted);
}

.result-main {
  display: flex;
  justify-content: space-between;
  gap: var(--space-3);
  align-items: center;
}

.progress-track {
  height: 8px;
  border-radius: var(--radius-sm);
  background: var(--color-border);
  margin-top: var(--space-2);
  overflow: hidden;
}

.progress-value {
  height: 100%;
  background: linear-gradient(90deg, var(--color-accent), var(--color-primary));
}

.result-message {
  margin: var(--space-2) 0 0;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  word-break: break-all;
}
</style>
