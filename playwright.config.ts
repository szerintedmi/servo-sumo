import { defineConfig } from '@playwright/test';

const PORT = 5199;
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 240_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: 'list',
  use: { baseURL: `http://localhost:${PORT}`, viewport: { width: 1280, height: 860 }, trace: 'retain-on-failure' },
  // Tests the production build, which also lets them run next to an open `bun run dev`.
  webServer: { command: `bunx --bun vite build --outDir node_modules/.e2e && bunx --bun vite preview --outDir node_modules/.e2e --port ${PORT} --strictPort`, url: `http://localhost:${PORT}`, reuseExistingServer: false },
});
