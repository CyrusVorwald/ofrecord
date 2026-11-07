import { testWorkers } from "@ofrecord/typescript-config/test-workers.ts";
import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
import type { BrowserContextOptions } from "playwright";
import { defineConfig } from "vitest/config";
import { shared } from "./vite.shared.ts";

/**
 * OFRECORD_TEST_WORKERS caps the package's workers: the jsdom workers and the Chromium pages a
 * story project opens at once (Vitest's browser pool reads only the project's own maxWorkers). The
 * jsdom and story projects run side by side in one group, where Vitest requires one worker count,
 * so each takes half the cap, at least one; the PDF stories, and after them the stories under a
 * coarse pointer, each alone in a group of its own, take all of it.
 */
const workers = testWorkers();
const half = workers && { maxWorkers: Math.max(1, Math.floor(workers / 2)) };

/**
 * Stories as tests in Chromium with axe, one project of them: those tagged `pdf` (the files that
 * open PDFs in the viewer, many times over), every other, or those tagged `motion`. A project runs
 * under reduced motion unless `motion` is set, as the e2e tests do (playwright.config.ts): a layer
 * is drawn at once, so a story reads it settled, not fading in under load. Those tagged `motion`,
 * the dialog, sheet, popover, menu, toast and palette, run again at full motion, which only a
 * reader without reduced motion sees: focus or a measure taken before an enter animation ends, an
 * end event that never fires, a layer left half shown. Those tagged `touch` run only under a
 * coarse pointer, in a project of their own (`context`), since a tap size keys to the pointer, not
 * the width (PH-3); those of them in a `motion` file are tagged `touch-motion` as well and run
 * again at full motion under it, since a tag filter takes any tag it names, not all of them.
 */
const stories = (
  name: string,
  tags: { include?: string[]; exclude?: string[] },
  test: Record<string, unknown> = {},
  motion = false,
  context: BrowserContextOptions = {},
) => ({
  extends: "./.storybook/vite.config.ts",
  plugins: [storybookTest({ configDir: ".storybook", tags })],
  test: {
    name,
    ...half,
    ...test,
    // A story that opens the first PDF in its file waits on PDFium's start (document-viewer.stories.tsx).
    testTimeout: 45_000,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({
        contextOptions: { ...(motion ? {} : { reducedMotion: "reduce" as const }), ...context },
      }),
      instances: [{ browser: "chromium" as const }],
    },
  },
});

/**
 * The unit tests in jsdom, and every story as a test in Chromium with axe. The package's `test`
 * script (tools/web-test.ts) runs each project apart, and the stories and the touch stories each in
 * four shards, each its own Vitest and Chromium: one browser for every story file closed partway
 * under memory pressure and skipped over a hundred of them (end-of-wave fix list, 29 October).
 * `vitest run` alone still runs every project.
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
          include: ["src/**/*.test.ts", "src/**/*.test.tsx", ".storybook/**/*.test.ts"],
          setupFiles: ["src/testing/setup.ts"],
          restoreMocks: true,
          unstubGlobals: true,
        },
      },
      stories("stories", { exclude: ["pdf", "touch"] }),
      stories("motion stories", { include: ["motion"], exclude: ["touch"] }, {}, true),
      // The stories that draw PDFs run after the rest, alone (sequence.groupOrder): PDFium's
      // WebAssembly is CPU-bound, and beside the jsdom and story workers saturating every core it
      // took 13 to 26 s to draw one page, over the 45 s budget for a story opening ten in turn.
      stories(
        "pdf stories",
        { include: ["pdf"], exclude: ["touch"] },
        {
          ...(workers && { maxWorkers: workers }),
          sequence: { groupOrder: 1 },
        },
      ),
      // A story is tagged `touch` when its play holds a control at 44 px because of its tap size: a
      // coarse pointer's, as the ui package's touch project has it. No viewport here, so the
      // story's own sizes the page. Last, after the PDF stories, since two touch stories open PDFs;
      // the order matters only to a bare `vitest run`, as tools/web-test.ts runs each project apart.
      stories(
        "stories touch",
        { include: ["touch"] },
        {
          ...(workers && { maxWorkers: workers }),
          sequence: { groupOrder: 2 },
        },
        false,
        { hasTouch: true, isMobile: true },
      ),
      // The touch stories of the files tagged `motion`, again at full motion under the same
      // pointer: as "motion stories" runs the rest of those files.
      stories(
        "motion stories touch",
        { include: ["touch-motion"] },
        {
          ...(workers && { maxWorkers: workers }),
          sequence: { groupOrder: 3 },
        },
        true,
        { hasTouch: true, isMobile: true },
      ),
    ],
  },
});
