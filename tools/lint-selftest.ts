/**
 * Proves the import rules in biome.json fire (Biome replaces override options per file, so an
 * overlapping override can silence another). Each fixture must produce its rule's diagnostic: the
 * restricted imports, and a relative import without its `.ts` extension where Node runs the source,
 * which typechecks and passes Vitest under bundler resolution but fails under Node.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

const restricted: Record<string, string> = {
  "packages/service/src/zz_selftest_adapter.ts": 'import "@ofrecord/adapter-local";\n',
  "packages/service/src/zz_selftest_helpers.ts": 'import "@ofrecord/db/testing";\n',
  "packages/service/src/zz_selftest_vitest.ts": 'import "vitest";\n',
  "packages/service/src/zz_selftest_fixtures.ts": 'import "@ofrecord/engine/fixtures";\n',
  "packages/service/src/zz_selftest_glossary.ts": 'import "@ofrecord/glossary";\n',
  "apps/api/src/zz_selftest_profile_helpers.ts": 'import "@ofrecord/service/testing";\n',
  "packages/adapters/local/src/zz_selftest_helpers.ts": 'import "@ofrecord/ports/testing";\n',
  "packages/engine/src/zz_selftest_api_test.test.ts": 'import "@ofrecord/adapter-local";\n',
};
const extensionless: Record<string, string> = {
  "apps/api/src/zz_selftest_extension.ts": 'export * from "./caller";\n',
  "packages/service/src/zz_selftest_extension.ts": 'export * from "./errors";\n',
  "packages/schemas/src/zz_selftest_extension.ts": 'export * from "./http";\n',
  "tools/zz_selftest_extension.ts": 'export * from "./lib/files";\n',
};
const rules = [
  { rule: "style/noRestrictedImports", fixtures: restricted },
  { rule: "correctness/useImportExtensions", fixtures: extensionless },
];
const fixtures = Object.assign({}, restricted, extensionless);
const failures: string[] = [];
try {
  for (const { rule, fixtures: set } of rules) {
    for (const [file, text] of Object.entries(set)) {
      mkdirSync(file.slice(0, file.lastIndexOf("/")), { recursive: true });
      writeFileSync(file, text);
      // Only an error fails the check; a rule left at its default level would only warn.
      let output = "";
      try {
        execFileSync("pnpm", ["exec", "biome", "lint", `--only=${rule}`, file], {
          encoding: "utf8",
          stdio: "pipe",
        });
      } catch (error) {
        output =
          String((error as { stdout?: string }).stdout ?? "") +
          String((error as { stderr?: string }).stderr ?? "");
      }
      if (!output.includes(rule.split("/")[1] as string)) failures.push(`${file} (${rule})`);
    }
  }
} finally {
  for (const file of Object.keys(fixtures)) rmSync(file, { force: true });
}
if (failures.length) {
  console.error(`Import rules did not fire for:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log(
  `lint-selftest: ${Object.keys(restricted).length} restricted imports and ${Object.keys(extensionless).length} extensionless imports refused`,
);
