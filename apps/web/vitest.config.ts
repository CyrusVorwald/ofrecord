import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";
import { shared } from "./vite.shared.ts";

/** The unit tests in jsdom, and every story as a test in Chromium with axe. */
export default defineConfig({
  test: {
    projects: [
      {
        resolve: shared.resolve,
        test: {
          name: "web",
          environment: "jsdom",
          include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
          setupFiles: ["src/testing/setup.ts"],
          restoreMocks: true,
          unstubGlobals: true,
        },
      },
      {
        extends: "./.storybook/vite.config.ts",
        plugins: [storybookTest({ configDir: ".storybook" })],
        test: {
          name: "stories",
          // A story that opens the first PDF in its file waits on PDFium's start (document-viewer.stories.tsx).
          testTimeout: 45_000,
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: "chromium" }],
          },
        },
      },
    ],
  },
});
