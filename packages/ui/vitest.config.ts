import { testWorkers } from "@ofrecord/typescript-config/test-workers.ts";
import tailwindcss from "@tailwindcss/vite";
import viteReact from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import type { BrowserContextOptions } from "playwright";
import { defineConfig } from "vitest/config";

const workers = testWorkers();

/**
 * The components in Chromium, styled by `globals.css`, for what only a browser shows: focus, layout,
 * a pointer's type, and animation. A reader who asks for reduced motion is the default, as in the web
 * app's end-to-end tests; `touch` is a phone's coarse pointer.
 */
const browser = (name: string, include: string, context: BrowserContextOptions = {}) => ({
  plugins: [tailwindcss(), viteReact()],
  resolve: { tsconfigPaths: true },
  test: {
    name,
    include: [include],
    setupFiles: ["src/testing/browser-setup.ts"],
    browser: {
      enabled: true,
      headless: true,
      screenshotFailures: false,
      provider: playwright({ contextOptions: { reducedMotion: "reduce", ...context } }),
      instances: [{ browser: "chromium" as const }],
    },
  },
});

/** The unit tests in Node, and the browser tests in Chromium, with a fine pointer and a coarse one. */
export default defineConfig({
  test: {
    ...(workers && { maxWorkers: workers }),
    projects: [
      { test: { name: "ui", include: ["src/**/*.test.ts"] } },
      browser("ui browser", "src/**/*.browser.test.tsx"),
      browser("ui touch", "src/**/*.touch.test.tsx", {
        hasTouch: true,
        isMobile: true,
        viewport: { width: 390, height: 844 },
      }),
    ],
  },
});
