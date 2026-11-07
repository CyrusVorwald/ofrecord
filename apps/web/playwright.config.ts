import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { testWorkers } from "@ofrecord/typescript-config/test-workers.ts";
import { defineConfig, devices } from "@playwright/test";

// The repository's .env, as `pnpm dev` reads it, so MAILPIT_URL and the slot's ports reach the tests.
const envFile = fileURLToPath(new URL("../../.env", import.meta.url));
const dotenv = existsSync(envFile) ? parseEnv(readFileSync(envFile, "utf8")) : {};
if (existsSync(envFile)) process.loadEnvFile(envFile);
// The browser tests run against the slot's own `<db>_e2e` beside `.env`'s database, as ci:local
// does (tools/ci-local.ts), whatever DATABASE_URL the shell exports, so a run never touches the
// dev database or another slot's; the web server makes it again first (apps/api/src/
// e2e-database.ts). With no `.env` (CI, ci:local's checkout) the exported DATABASE_URL stands.
const slotUrl = dotenv.DATABASE_URL;
if (slotUrl) {
  const e2e = new URL(slotUrl);
  e2e.pathname = `/${decodeURIComponent(e2e.pathname.slice(1))}_e2e`;
  // Read by the specs that reach the database themselves (organization-setup, delivery, join).
  process.env.DATABASE_URL = e2e.toString();
}

// The production process on the slot's port, 3100 + 10n (`pnpm dev:slot`), or on PORT where one is
// set. It serves the web app built in apps/web/dist, so `pnpm --filter @ofrecord/web build` runs
// first (turbo's test:e2e depends on it).
const port = process.env.PORT || String(Number(process.env.WEB_PORT || 3000) + 100);
const baseURL = `http://localhost:${port}`;
// OFRECORD_TEST_WORKERS, from the environment or .env, caps the workers; unset, Playwright's default.
const workers = testWorkers();

// The specs of the emailed pages, judged on a phone with no script alone (K-18).
const emailed = "email-(approve|held|return-asks|veto|condition|participant|access-code)";
const emailedOnly = new RegExp(`${emailed}\\.spec\\.ts$`);

export default defineConfig({
  testDir: "./e2e",
  // The realm's bouncer, added to a Keycloak that started before it was in the realm file.
  globalSetup: "./e2e/global-setup.ts",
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
      ...(process.env.DATABASE_URL ? { DATABASE_URL: process.env.DATABASE_URL } : {}),
      ...(slotUrl ? { OFRECORD_E2E_SLOT_DATABASE_URL: slotUrl } : {}),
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
      testIgnore: emailedOnly,
      // A test tagged @phone is the phone's alone, and one tagged @touch a coarse pointer's;
      // @desktop and @once run here.
      grepInvert: /@phone|@touch/,
    },
    {
      // The main app at the acceptance width, 390 px, on a phone with JavaScript.
      name: "phone",
      use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } },
      testIgnore: emailedOnly,
      // A test tagged @desktop is the desktop's alone, and one tagged @once, whose result does not
      // depend on the width, runs on the desktop only.
      grepInvert: /@desktop|@once/,
    },
    {
      // A tablet, tapped: an iPad Pro 11 in landscape, 1194 px wide with a coarse pointer, so the
      // desktop's layout at the touch size (PH-3). Only the tests tagged @touch run here. Chromium,
      // since the descriptor's WebKit is not installed; its touch emulation gives (pointer: coarse).
      name: "tablet",
      use: { ...devices["iPad Pro 11 landscape"], browserName: "chromium" },
      testIgnore: emailedOnly,
      grep: /@touch/,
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
      testMatch: new RegExp(`(${emailed}|sign-up|verify)\\.spec\\.ts$`),
    },
  ],
});
