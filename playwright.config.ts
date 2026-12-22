import { defineConfig } from '@playwright/test';

const PORT = 5199;
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 240_000,
  expect: { timeout: 20_000 },
  // Each test has its own browser profile. Training is heavy, so not one per core.
  fullyParallel: true, workers: process.env.CI ? 2 : 4,
  reporter: 'list',
  use: { baseURL: `http://localhost:${PORT}`, viewport: { width: 1280, height: 860 }, trace: 'retain-on-failure' },
  // The real server with the production build and an empty database. Runs next to an open `bun run dev`.
  webServer: { command: 'rm -rf node_modules/.e2e-data && bunx --bun vite build --outDir node_modules/.e2e && bun server/main.ts',
    env: { PORT: String(PORT), DIST_DIR: 'node_modules/.e2e', DATA_DIR: 'node_modules/.e2e-data' }, url: `http://localhost:${PORT}`, reuseExistingServer: false },
});
