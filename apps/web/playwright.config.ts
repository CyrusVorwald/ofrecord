import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { testWorkers } from "@ofrecord/typescript-config/test-workers.ts";
import { defineConfig, devices } from "@playwright/test";

// The repository's .env, as `pnpm dev` reads it, so MAILPIT_URL and the slot's ports reach the tests.
const envFile = fileURLToPath(new URL("../../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

// The production process on the slot's port, 3100 + 10n (`pnpm dev:slot`), or on PORT where one is
// set. It serves the web app built in apps/web/dist, so `pnpm --filter @ofrecord/web build` runs
// first (turbo's test:e2e depends on it).
const port = process.env.PORT || String(Number(process.env.WEB_PORT || 3000) + 100);
const baseURL = `http://localhost:${port}`;
// OFRECORD_TEST_WORKERS, from the environment or .env, caps the workers; unset, Playwright's default.
const workers = testWorkers();

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  ...(workers && { workers }),
  reporter: process.env.CI ? "github" : "list",
  // Enter animations off, so a scan or a screenshot sees the settled page.
  use: { baseURL, trace: "retain-on-failure", reducedMotion: "reduce" },
  // The runner owns the server it tests: started here and stopped after, never one already
  // listening, so a server left on the port fails the run instead of being tested.
  webServer: {
    // A slot's own <db>_e2e is made again first, migrated and seeded, so each run starts from a
    // known state (apps/api/src/e2e-database.ts); CI's database is left as its steps made it.
    command: "node src/e2e-database.ts && node src/main.ts",
    cwd: "../api",
    // No Anthropic key, whatever .env holds: the committed replies serve the assistant, so the
    // tests are deterministic and call out to no one (ADR 0009, section 2).
    env: {
      NODE_ENV: "production",
      PORT: port,
      OFRECORD_PUBLIC_URL: baseURL,
      OFRECORD_SECRET_ANTHROPIC_KEY: "",
    },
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
      testIgnore:
        /email-(approve|held|return-asks|veto|condition|participant|access-code)\.spec\.ts$/,
    },
    {
      // The main app at the acceptance width, 390 px, on a phone with JavaScript.
      name: "phone",
      use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } },
      testIgnore:
        /email-(approve|held|return-asks|veto|condition|participant|access-code)\.spec\.ts$/,
    },
    {
      // The emailed pages must work on a phone with no JavaScript, at the 390 px acceptance width.
      name: "phone-no-js",
      use: {
        ...devices["Pixel 7"],
        viewport: { width: 390, height: 844 },
        javaScriptEnabled: false,
      },
      // Sign-up's pages are server pages too, which work with no script (wave 7, OWN-2).
      testMatch:
        /(email-(approve|held|return-asks|veto|condition|participant|access-code)|sign-up|verify)\.spec\.ts$/,
    },
  ],
});
