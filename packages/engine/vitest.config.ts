import { testWorkers } from "@ofrecord/typescript-config/test-workers.ts";
import { defineConfig } from "vitest/config";

const workers = testWorkers();
export default defineConfig({ test: { name: "engine", ...(workers && { maxWorkers: workers }) } });
