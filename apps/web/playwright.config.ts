import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

// The repository's .env, as `pnpm dev` reads it, so MAILPIT_URL and the slot's ports reach the tests.
const envFile = fileURLToPath(new URL("../../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

// The production process on the slot's port, 3100 + 10n (`pnpm dev:slot`), or on PORT where one is
// set. It serves the web app built in apps/web/dist, so `pnpm --filter @ofrecord/web build` runs
// first (turbo's test:e2e depends on it).
const port = process.env.PORT || String(Number(process.env.WEB_PORT || 3000) + 100);
const baseURL = `http://localhost:${port}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  reporter: process.env.CI ? "github" : "list",
  // Enter animations off, so a scan or a screenshot sees the settled page.
  use: { baseURL, trace: "retain-on-failure", reducedMotion: "reduce" },
  // The runner owns the server it tests: started here and stopped after, never one already
  // listening, so a server left on the port fails the run instead of being tested.
  webServer: {
    command: "node src/main.ts",
    cwd: "../api",
    env: { NODE_ENV: "production", PORT: port, OFRECORD_PUBLIC_URL: baseURL },
    url: `${baseURL}/healthz`,
    reuseExistingServer: false,
    stdout: "pipe",
    timeout: 120_000,
  },
  projects: [
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"] },
      // The emailed page is judged on the phone only.
      testIgnore: /email-(approve|held|return-asks|veto|condition|participant)\.spec\.ts$/,
    },
    {
      // The main app at the acceptance width, 390 px, on a phone with JavaScript.
      name: "phone",
      use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } },
      // The exit walk runs on the desktop and opens its own phone with no JavaScript for the email.
      testIgnore:
        /(email-approve|email-held|email-return-asks|email-veto|email-condition|email-participant|phase-1-exit)\.spec\.ts$/,
    },
    {
      // The emailed pages must work on a phone with no JavaScript, at the 390 px acceptance width.
      name: "phone-no-js",
      use: {
        ...devices["Pixel 7"],
        viewport: { width: 390, height: 844 },
        javaScriptEnabled: false,
      },
      testMatch: /email-(approve|held|return-asks|veto|condition|participant)\.spec\.ts$/,
    },
  ],
});
