import { defineConfig } from '@playwright/test';

/** Needs Postgres and LiveKit running (docker compose up -d), then starts the apps itself. */
/** Use a Chromium that is already installed instead of the one Playwright downloads. */
const executablePath = process.env.CHROMIUM_PATH;
const reuseExistingServer = !process.env.CI;
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  // Joining a call takes several seconds on a busy computer, with a camera and a microphone to start.
  expect: { timeout: 10_000 },
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  // `github` puts the reason next to the commit, where it can be read without signing in.
  reporter: process.env.CI ? [['github'], ['list'], ['html', { open: 'never' }]] : 'list',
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
