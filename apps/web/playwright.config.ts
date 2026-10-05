import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

// The repository's .env, as `pnpm dev` reads it, so MAILPIT_URL and the slot's ports reach the tests.
const envFile = fileURLToPath(new URL("../../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${process.env.WEB_PORT ?? 3000}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  reporter: process.env.CI ? "github" : "list",
  // Enter animations off, so a scan or a screenshot sees the settled page.
  use: { baseURL, trace: "retain-on-failure", reducedMotion: "reduce" },
  ...(process.env.E2E_BASE_URL
    ? {}
    : {
        // The API first, then the web app whose dev server proxies to it.
        webServer: [
          {
            command: "pnpm --filter @ofrecord/api dev",
            url: `http://localhost:${process.env.API_PORT ?? 3001}/healthz`,
            reuseExistingServer: !process.env.CI,
            timeout: 120_000,
          },
          {
            command: "pnpm dev",
            url: baseURL,
            reuseExistingServer: !process.env.CI,
            timeout: 120_000,
          },
        ],
      }),
  projects: [
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"] },
      // The emailed page is judged on the phone only.
      testIgnore: /email-approve\.spec\.ts$/,
    },
    {
      // The main app at the acceptance width, 390 px, on a phone with JavaScript.
      name: "phone",
      use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } },
      // The exit walk runs on the desktop and opens its own phone with no JavaScript for the email.
      testIgnore: /(email-approve|phase-1-exit)\.spec\.ts$/,
    },
    {
      // The emailed approval page and the portal must work here: a phone with no JavaScript.
      // 390 px is the acceptance width. Chromium only in CI.
      name: "phone-no-js",
      use: {
        ...devices["Pixel 7"],
        viewport: { width: 390, height: 844 },
        javaScriptEnabled: false,
      },
      testMatch: /email-approve\.spec\.ts$/,
    },
  ],
});
