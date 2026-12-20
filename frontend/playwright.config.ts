import { defineConfig, devices } from "@playwright/test";

/**
 * E2E runs against the Vite dev server in explicit mock mode (deterministic fixtures, visible
 * banner). Set E2E_LIVE_BASE_URL to also run the read-only live smoke spec against a real API.
 */
const PORT = Number(process.env.E2E_PORT ?? 5175);

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 1000 } }, testIgnore: /live\.spec/ },
    { name: "mobile", use: { ...devices["Pixel 7"] }, testIgnore: /live\.spec/ },
    { name: "live", testMatch: /live\.spec/, use: { ...devices["Desktop Chrome"], baseURL: process.env.E2E_LIVE_BASE_URL } },
  ],
  webServer: {
    command: `VITE_USE_MOCKS=true VITE_DEV_PORT=${PORT} npx vite`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
