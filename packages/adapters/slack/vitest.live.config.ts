import { defineConfig } from "vitest/config";

/** The hand-run live check (`pnpm --filter @ofrecord/adapter-slack test:live`): its files alone, never `vitest run`'s. */
export default defineConfig({ test: { include: ["src/*.live.ts"] } });
