import { defineConfig, devices } from '@playwright/test';

// e2e runs against the production build (vite preview), so the CSP / Trusted Types of the real
// page are exercised too. The built-in AI is always mocked (design.md §13); no real model is used.
const PORT = 4173;
const BASE = '/speed-reading-demo/';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://localhost:${PORT}${BASE}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npm run build && npx vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}${BASE}`,
    env: { VITE_BASE: BASE },
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
