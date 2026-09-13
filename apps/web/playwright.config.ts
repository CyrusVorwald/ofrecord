import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL, trace: "retain-on-failure" },
  ...(process.env.E2E_BASE_URL
    ? {}
    : {
        webServer: {
          command: "pnpm dev",
          url: baseURL,
          reuseExistingServer: !process.env.CI,
          timeout: 120_000,
        },
      }),
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    {
      // The emailed approval page and the portal must work here: a phone with no JavaScript. Chromium only in CI.
      name: "phone-no-js",
      use: { ...devices["Pixel 7"], javaScriptEnabled: false },
    },
  ],
});
