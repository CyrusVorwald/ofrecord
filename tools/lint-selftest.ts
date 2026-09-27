/**
 * Proves the import rules in biome.json fire (Biome replaces override options per file, so an
 * overlapping override can silence another). Each fixture must produce its rule's diagnostic: the
 * restricted imports, and a relative import without its `.ts` extension where Node runs the source,
 * which typechecks and passes Vitest under bundler resolution but fails under Node. Since an
 * override restates the groups of the one it overlaps, every override for runtime code must carry
 * the test-helper group whole, which is checked first.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

interface Override {
  includes: string[];
  linter?: {
    rules?: {
      style?: {
        noRestrictedImports?: { options: { patterns: { group: string[]; message: string }[] } };
      };
    };
  };
}
const overrides = (JSON.parse(readFileSync("biome.json", "utf8")) as { overrides: Override[] })
  .overrides;
const runtime = overrides.filter((o) => o.includes.includes("!**/*.test.ts"));
const helperGroups = runtime.map(
  (o) =>
    o.linter?.rules?.style?.noRestrictedImports?.options.patterns.find((p) =>
      p.message.startsWith("Test helpers"),
    )?.group ?? [],
);
const helpers = new Set(helperGroups.flat());
const unsynced = runtime.filter((_, i) => (helperGroups[i] ?? []).length !== helpers.size);
if (runtime.length < 3 || unsynced.length) {
  console.error(
    `Every runtime override must restate the test-helper group (${[...helpers].join(", ")}); these do not:\n  ${unsynced.map((o) => o.includes.join(" ")).join("\n  ")}`,
  );
  process.exit(1);
}

const restricted: Record<string, string> = {
  "packages/service/src/zz_selftest_adapter.ts": 'import "@ofrecord/adapter-local";\n',
  "packages/service/src/zz_selftest_helpers.ts": 'import "@ofrecord/db/testing";\n',
  "packages/service/src/zz_selftest_vitest.ts": 'import "vitest";\n',
  "packages/service/src/zz_selftest_fixtures.ts": 'import "@ofrecord/engine/fixtures";\n',
  "packages/service/src/zz_selftest_glossary.ts": 'import "@ofrecord/glossary";\n',
  "apps/api/src/zz_selftest_adapter.ts": 'import "@ofrecord/adapter-local";\n',
  "apps/api/src/zz_selftest_profile_helpers.ts": 'import "@ofrecord/service/testing";\n',
  "apps/web/src/zz_selftest_ui_testing.ts": 'import "@ofrecord/ui/testing/colours";\n',
  "apps/api/src/zz_selftest_ui.ts": 'import "@ofrecord/ui/classes/button";\n',
  "apps/api/src/zz_selftest_ui_root.ts": 'import "@ofrecord/ui";\n',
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
