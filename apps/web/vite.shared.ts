import tailwindcss from "@tailwindcss/vite";
import viteReact from "@vitejs/plugin-react";
import type { UserConfig } from "vite";

/** What the app, Storybook, and the tests build the components with. */
export const shared = {
  resolve: { tsconfigPaths: true },
  plugins: [tailwindcss(), viteReact()],
} satisfies UserConfig;
