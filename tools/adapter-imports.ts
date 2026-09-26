/**
 * Adapter packages may be imported by one module only: the deployment profile loader (ADR 0006).
 * Test support directories (`src/testing`, `src/fixtures`) are imported by tests and by each other
 * only; Biome guards the package specifiers and this guards the relative paths.
 */
import { readFileSync } from "node:fs";
import { files } from "./lib/files.ts";

const allowedFile = "apps/api/src/profile.ts";
const roots = ["apps", "packages"];
const failures: string[] = [];

const testOnly: string[] = [];
const isTestCode = (file: string) =>
  /\.test\.tsx?$/.test(file) ||
  /(^|\/)(testing|fixtures)\//.test(file) ||
  /vitest\.config\.ts$/.test(file);
for (const root of roots) {
  for (const file of files(root)) {
    const text = readFileSync(file, "utf8");
    if (
      file !== allowedFile &&
      !file.startsWith("packages/adapters/") &&
      /from\s+["']@ofrecord\/adapter-[^"']+["']/.test(text)
    ) {
      failures.push(file);
    }
    if (!isTestCode(file) && /from\s+["']\.\.?\/(?:[^"']*\/)?(testing|fixtures)\//.test(text)) {
      testOnly.push(file);
    }
  }
}
if (failures.length) {
  console.error(`Adapter packages imported outside ${allowedFile}:\n  ${failures.join("\n  ")}`);
}
if (testOnly.length) {
  console.error(`Test support imported outside tests:\n  ${testOnly.join("\n  ")}`);
}
if (failures.length || testOnly.length) process.exit(1);
console.log(
  "adapter-imports: only the profile loader imports adapters; only tests import test support",
);
