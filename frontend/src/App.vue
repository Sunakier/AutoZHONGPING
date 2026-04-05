<template>
  <div class="app-shell">
    <header class="app-header">
      <nav class="compact-nav">
        <RouterLink to="/upload">上传</RouterLink>
        <RouterLink to="/tasks">任务</RouterLink>
        <RouterLink to="/exports">导出</RouterLink>
        <RouterLink to="/settings">设置</RouterLink>
      </nav>
    </header>
    <main class="app-main">
      <router-view />
    </main>
  </div>
</template>

<style scoped>
.app-shell {
  width: 100%;
  max-width: 1920px;
  margin: 0;
  padding: var(--space-2) var(--space-3) var(--space-4);
}

.app-header {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
  padding: 6px 8px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--color-surface) 94%, var(--color-surface-muted));
  box-shadow: var(--shadow-sm);
}

.compact-nav {
  display: flex;
  gap: var(--space-1);
  flex-wrap: wrap;
}

nav a {
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  font-size: 13px;
}

nav a.router-link-active {
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: var(--color-surface);
  text-decoration: none;
}

.app-main {
  min-height: calc(100vh - 60px);
}
</style>
