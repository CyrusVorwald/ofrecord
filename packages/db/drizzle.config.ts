import { defineConfig } from "drizzle-kit";

/** `generate` only. `push` is never used: it introspects and would drop the policies and triggers it does not know. */
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/index.ts",
  out: "./migrations",
});
