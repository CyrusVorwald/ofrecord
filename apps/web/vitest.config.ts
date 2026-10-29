import { testWorkers } from "@ofrecord/typescript-config/test-workers.ts";
import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";
import { shared } from "./vite.shared.ts";

/**
 * OFRECORD_TEST_WORKERS caps the package's workers: the jsdom workers and the Chromium pages a
 * story project opens at once (Vitest's browser pool reads only the project's own maxWorkers). The
 * jsdom and story projects run side by side in one group, where Vitest requires one worker count,
 * so each takes half the cap, at least one; the PDF stories, alone after them, take all of it.
 */
const workers = testWorkers();
const half = workers && { maxWorkers: Math.max(1, Math.floor(workers / 2)) };

/**
 * Stories as tests in Chromium with axe, one project of them: those tagged `pdf` (the files that
 * open PDFs in the viewer, many times over), or every other.
 */
const stories = (name: string, pdf: boolean, test: Record<string, unknown> = {}) => ({
  extends: "./.storybook/vite.config.ts",
  plugins: [
    storybookTest({
      configDir: ".storybook",
      tags: pdf ? { include: ["pdf"] } : { exclude: ["pdf"] },
    }),
  ],
  test: {
    name,
    ...half,
    ...test,
    // A story that opens the first PDF in its file waits on PDFium's start (document-viewer.stories.tsx).
    testTimeout: 45_000,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" as const }],
    },
  },
});

/**
 * The unit tests in jsdom, and every story as a test in Chromium with axe. The package's `test`
 * script runs the stories in four shards, each its own Vitest and Chromium, then the PDF stories:
 * one browser for every story file closed partway under memory pressure and skipped over a hundred
 * of them (end-of-wave fix list, 29 October). `vitest run` alone still runs every project.
 */
export default defineConfig({
  test: {
    projects: [
      {
        resolve: shared.resolve,
        test: {
          name: "web",
          ...half,
          environment: "jsdom",
          include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
          setupFiles: ["src/testing/setup.ts"],
          restoreMocks: true,
          unstubGlobals: true,
        },
      },
      stories("stories", false),
      // The stories that draw PDFs run after the rest, alone (sequence.groupOrder): PDFium's
      // WebAssembly is CPU-bound, and beside the jsdom and story workers saturating every core it
      // took 13 to 26 s to draw one page, over the 45 s budget for a story opening ten in turn.
      stories("pdf stories", true, {
        ...(workers && { maxWorkers: workers }),
        sequence: { groupOrder: 1 },
      }),
    ],
  },
});
