import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  globalSetup: './tests/e2e/build.ts',
  timeout: 240_000,
  expect: { timeout: 20_000 },
  // Each test has its own browser profile. Training is heavy, so not one per core.
  fullyParallel: true, workers: process.env.CI ? 2 : 4,
  reporter: 'list',
  // A click that can't happen fails with its line, instead of using up the whole test's time.
  use: { actionTimeout: 30_000, viewport: { width: 1280, height: 860 }, trace: 'retain-on-failure' },
});
