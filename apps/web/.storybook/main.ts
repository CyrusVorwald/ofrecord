import type { StorybookConfig } from "@storybook/react-vite";

/**
 * Stories sit beside the product components they show, and each is a test: Vitest runs them in a
 * browser with axe (vitest.config.ts), so a component's states are written once.
 */
const config: StorybookConfig = {
  stories: ["../src/**/*.stories.tsx"],
  addons: ["@storybook/addon-a11y", "@storybook/addon-vitest"],
  framework: {
    name: "@storybook/react-vite",
    options: { builder: { viteConfigPath: ".storybook/vite.config.ts" } },
  },
  core: { disableTelemetry: true },
};
export default config;
