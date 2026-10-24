import tailwindcss from "@tailwindcss/vite";
import viteReact from "@vitejs/plugin-react";
import type { UserConfig } from "vite";
import { schemaText } from "../../tools/lib/schema-text.ts";

/**
 * What the app, Storybook, and the tests build the components with: the contracts the browser
 * checks a form by come without the text they document themselves with (`schemaText`).
 */
export const shared = {
  resolve: { tsconfigPaths: true },
  plugins: [schemaText(), tailwindcss(), viteReact()],
} satisfies UserConfig;
