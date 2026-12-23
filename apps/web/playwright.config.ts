import { defineConfig } from '@playwright/test';

/** Needs Postgres and LiveKit running (docker compose up -d), then starts the apps itself. */
/** Use a Chromium that is already installed instead of the one Playwright downloads. */
const executablePath = process.env.CHROMIUM_PATH;
const reuseExistingServer = !process.env.CI;
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: executablePath ? { executablePath } : {},
  },
  webServer: [
    {
      command: 'pnpm --filter @interject/db migrate && pnpm --filter @interject/api exec tsx src/main.ts',
      url: 'http://localhost:4000/readyz',
      cwd: '../..',
      reuseExistingServer,
    },
    { command: 'pnpm start', url: 'http://localhost:3000', reuseExistingServer },
    {
      command: 'pnpm --filter @interject/agent dev:scripted',
      cwd: '../..',
      reuseExistingServer,
      wait: { stdout: /worker ready/ },
    },
  ],
});
