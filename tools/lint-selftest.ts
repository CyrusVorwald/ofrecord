/**
 * Proves the import restrictions in biome.json fire (Biome replaces override options per file, so an
 * overlapping override can silence another). Each fixture must produce a diagnostic.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

const fixtures: Record<string, string> = {
  "packages/service/src/zz_selftest_adapter.ts": 'import "@ofrecord/adapter-local";\n',
  "packages/service/src/zz_selftest_helpers.ts": 'import "@ofrecord/db/testing";\n',
  "packages/service/src/zz_selftest_vitest.ts": 'import "vitest";\n',
  "packages/service/src/zz_selftest_fixtures.ts": 'import "@ofrecord/engine/fixtures";\n',
  "packages/service/src/zz_selftest_glossary.ts": 'import "@ofrecord/glossary";\n',
  "apps/api/src/zz_selftest_profile_helpers.ts": 'import "@ofrecord/service/testing";\n',
  "packages/adapters/local/src/zz_selftest_helpers.ts": 'import "@ofrecord/ports/testing";\n',
  "packages/engine/src/zz_selftest_api_test.test.ts": 'import "@ofrecord/adapter-local";\n',
};
const failures: string[] = [];
try {
  for (const [file, text] of Object.entries(fixtures)) {
    mkdirSync(file.slice(0, file.lastIndexOf("/")), { recursive: true });
    writeFileSync(file, text);
    let output = "";
    try {
      execFileSync("pnpm", ["exec", "biome", "lint", "--only=style/noRestrictedImports", file], {
        encoding: "utf8",
        stdio: "pipe",
      });
    } catch (error) {
      output =
        String((error as { stdout?: string }).stdout ?? "") +
        String((error as { stderr?: string }).stderr ?? "");
    }
    if (!/noRestrictedImports/.test(output)) failures.push(file);
  }
} finally {
  for (const file of Object.keys(fixtures)) rmSync(file, { force: true });
}
if (failures.length) {
  console.error(`Import restrictions did not fire for:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log(`lint-selftest: ${Object.keys(fixtures).length} restricted imports refused`);
