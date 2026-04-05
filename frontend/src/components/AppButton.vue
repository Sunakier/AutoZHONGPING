<script setup lang="ts">
withDefaults(
  defineProps<{
    type?: "button" | "submit";
    variant?: "primary" | "secondary" | "danger";
    disabled?: boolean;
  }>(),
  {
    type: "button",
    variant: "primary",
    disabled: false
  }
);
</script>

<template>
  <button class="app-button" :class="`app-button--${variant}`" :type="type" :disabled="disabled">
    <slot />
  </button>
</template>

<style scoped>
.app-button {
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  padding: var(--space-2) var(--space-4);
  font-size: var(--text-sm);
  font-family: var(--font-family-ui);
  cursor: pointer;
  transition: background-color 180ms ease, border-color 180ms ease;
}

.app-button:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.app-button--primary {
  background: var(--color-primary);
  color: var(--color-surface);
}

.app-button--primary:hover:not(:disabled) {
  background: var(--color-primary-strong);
}

.app-button--secondary {
  background: var(--color-surface);
  border-color: var(--color-border);
  color: var(--color-text);
}

.app-button--secondary:hover:not(:disabled) {
  background: var(--color-surface-muted);
}

.app-button--danger {
  background: var(--color-danger);
  color: var(--color-surface);
}
</style>
