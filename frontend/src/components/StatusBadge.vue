<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{
  label: string;
  tone?: "neutral" | "success" | "danger" | "warning" | "info";
}>();

const toneClass = computed(() => `status-badge--${props.tone ?? "neutral"}`);
</script>

<template>
  <span class="status-badge" :class="toneClass">{{ label }}</span>
</template>

<style scoped>
.status-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  color: var(--color-text);
  font-size: var(--text-xs);
}

.status-badge--success {
  background: color-mix(in srgb, var(--color-success) 15%, var(--color-surface));
  border-color: color-mix(in srgb, var(--color-success) 35%, var(--color-border));
  color: var(--color-success);
}

.status-badge--danger {
  background: color-mix(in srgb, var(--color-danger) 15%, var(--color-surface));
  border-color: color-mix(in srgb, var(--color-danger) 35%, var(--color-border));
  color: var(--color-danger);
}

.status-badge--warning {
  background: color-mix(in srgb, var(--color-warning) 15%, var(--color-surface));
  border-color: color-mix(in srgb, var(--color-warning) 35%, var(--color-border));
  color: var(--color-warning);
}

.status-badge--info {
  background: color-mix(in srgb, var(--color-info) 15%, var(--color-surface));
  border-color: color-mix(in srgb, var(--color-info) 35%, var(--color-border));
  color: var(--color-info);
}
</style>
