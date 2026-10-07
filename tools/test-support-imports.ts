/**
 * Test support directories (`src/testing`, `src/fixtures`) are imported by tests and by each other
 * only. Biome refuses the package specifiers (such as `@ofrecord/db/testing`, and adapters outside the
 * profile loader), which `pnpm lint-selftest` proves; a relative path to a test support directory
 * is what Biome cannot see, and this checks it, which `pnpm lint-selftest` also proves.
 */
import { readFileSync } from "node:fs";
import { files } from "./lib/files.ts";

const roots = ["apps", "packages"];
const testOnly: string[] = [];
const isTestCode = (file: string) =>
  /\.(test|spec)\.tsx?$/.test(file) ||
  /(^|\/)(testing|fixtures)\//.test(file) ||
  /vitest\.config\.ts$/.test(file);
for (const root of roots) {
  for (const file of files(root)) {
    const text = readFileSync(file, "utf8");
    if (
      !isTestCode(file) &&
      /(?:\bfrom|\bimport)\s*\(?\s*["']\.\.?\/(?:[^"']*\/)?(testing|fixtures)(?:\/|["'])/.test(text)
    ) {
      testOnly.push(file);
    }
  }
}
if (testOnly.length) {
  console.error(`Test support imported outside tests:\n  ${testOnly.join("\n  ")}`);
  process.exit(1);
}
console.log("test-support-imports: only tests import test support by a relative path");
