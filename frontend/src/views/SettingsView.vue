<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import AppButton from "../components/AppButton.vue";
import {
  fetchLlmSettings,
  saveLlmSettings,
  testLlmConnection
} from "../api/client";

const loading = ref(false);
const saving = ref(false);
const testing = ref(false);
const errorText = ref("");
const noticeText = ref("");
const testMessage = ref("");
const maskedKey = ref("");
const updatedAt = ref<string>("");

const form = reactive({
  baseUrl: "",
  apiKey: "",
  model: "",
  rpmLimit: 60
});

const loadSettings = async (): Promise<void> => {
  loading.value = true;
  errorText.value = "";
  noticeText.value = "";
  testMessage.value = "";
  try {
    const settings = await fetchLlmSettings();
    form.baseUrl = settings.baseUrl;
    form.model = settings.model;
    form.rpmLimit = settings.rpmLimit;
    form.apiKey = "";
    maskedKey.value = settings.apiKeyMasked;
    updatedAt.value = settings.updatedAt;
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : "加载设置失败";
  } finally {
    loading.value = false;
  }
};

const saveSettings = async (): Promise<void> => {
  saving.value = true;
  errorText.value = "";
  noticeText.value = "";
  try {
    const saved = await saveLlmSettings({
      baseUrl: form.baseUrl,
      apiKey: form.apiKey,
      model: form.model,
      rpmLimit: Number(form.rpmLimit)
    });
    maskedKey.value = saved.apiKeyMasked;
    updatedAt.value = saved.updatedAt;
    form.apiKey = "";
    noticeText.value = "已保存。新配置只会影响新建识别任务。";
  } catch (error) {
    errorText.value = error instanceof Error ? error.message : "保存失败";
  } finally {
    saving.value = false;
  }
};

const runConnectionTest = async (): Promise<void> => {
  testing.value = true;
  errorText.value = "";
  testMessage.value = "";
  try {
    const result = await testLlmConnection({
      baseUrl: form.baseUrl,
      apiKey: form.apiKey,
      model: form.model
    });
    testMessage.value = `连接成功：${result.model} / ${result.summary}`;
  } catch (error) {
    testMessage.value = error instanceof Error ? `连接失败：${error.message}` : "连接失败";
  } finally {
    testing.value = false;
  }
};

onMounted(() => {
  void loadSettings();
});
</script>

<template>
  <section class="settings-view">
    <header class="settings-header">
      <h2>LLM 设置</h2>
      <p>修改后的配置仅对新建识别任务生效，不会回写历史识别快照。</p>
    </header>

    <p v-if="loading">正在加载设置...</p>
    <p v-if="errorText" class="error-text" data-testid="settings-error">{{ errorText }}</p>
    <p v-if="noticeText" class="notice-text">{{ noticeText }}</p>

    <form v-if="!loading" class="settings-form" @submit.prevent="saveSettings">
      <label>
        API Base URL
        <input v-model="form.baseUrl" data-testid="settings-base-url" autocomplete="off" />
      </label>

      <label>
        Model
        <input v-model="form.model" data-testid="settings-model" autocomplete="off" />
      </label>

      <label>
        RPM Limit
        <input v-model.number="form.rpmLimit" data-testid="settings-rpm-limit" type="number" min="1" step="1" />
      </label>

      <label>
        API Key
        <input
          v-model="form.apiKey"
          data-testid="settings-api-key"
          type="password"
          placeholder="请输入明文 API Key（保存/测试连接时使用）"
          autocomplete="off"
        />
      </label>

      <p class="masked-key" data-testid="settings-api-key-masked">当前已保存 Key（遮罩）：{{ maskedKey || "(空)" }}</p>
      <p class="updated-at" v-if="updatedAt">最后更新时间：{{ new Date(updatedAt).toLocaleString() }}</p>

      <div class="actions">
        <AppButton
          variant="secondary"
          data-testid="settings-test-connection"
          :disabled="testing || saving"
          @click="runConnectionTest"
          >{{ testing ? "测试中..." : "测试连接" }}</AppButton
        >
        <AppButton
          variant="primary"
          type="submit"
          data-testid="settings-save"
          :disabled="saving || testing"
          >{{ saving ? "保存中..." : "保存设置" }}</AppButton
        >
      </div>

      <p v-if="testMessage" class="test-message" data-testid="settings-test-message">{{ testMessage }}</p>
    </form>
  </section>
</template>

<style scoped>
.settings-view {
  display: grid;
  gap: var(--space-4);
}

.settings-header h2 {
  margin: 0;
  font-size: var(--text-xl);
  font-family: var(--font-family-base);
}

.settings-header p {
  margin: var(--space-2) 0 0;
  color: var(--color-text-muted);
}

.settings-form {
  display: grid;
  gap: var(--space-3);
  max-width: 760px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  box-shadow: var(--shadow-sm);
  padding: var(--space-4);
}

.settings-form label {
  display: grid;
  gap: var(--space-1);
  font-size: var(--text-sm);
  color: var(--color-text-muted);
}

.settings-form input {
  width: 100%;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  padding: var(--space-2) var(--space-3);
  font-size: var(--text-sm);
  font-family: var(--font-family-ui);
  color: var(--color-text);
  background: var(--color-surface);
}

.masked-key,
.updated-at,
.test-message {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  word-break: break-all;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.error-text {
  color: var(--color-danger);
}

.notice-text {
  color: var(--color-success);
}
</style>
