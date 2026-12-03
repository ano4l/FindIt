// Browser tests for the main journeys (pnpm test:e2e). They run against e2e/server.js: the real API and
// the built front end on a throwaway database, with stand-ins for Stripe, Claude, email and the geocoder.
import { defineConfig } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT || 3100);

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.spec.js",
  // The journeys share one site and one mail outbox, so they run one after another.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  timeout: 60000,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    // CI installs Playwright's own Chromium. On your own computer, PW_CHANNEL=msedge (or chrome) uses a
    // browser you already have instead of downloading one.
    channel: process.env.PW_CHANNEL || undefined,
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "node e2e/server.js",
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 60000,
  },
});
