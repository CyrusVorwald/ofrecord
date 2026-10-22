/**
 * The rules biome.json itself decides, proved on fixtures linted at their real relative paths in a
 * temporary repository (tools/lib/biome.ts): the restricted imports of each override, test support
 * imported only by tests and stories, the `.ts` extension where Node runs the source, import
 * cycles type-only imports included, the engine's purity, the glossary's banned word as two GritQL
 * plugins, and the complexity limit failing CI. Biome's own detection is Biome's to test; these
 * hold the configuration.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { lintCopies } from "./lib/biome.ts";

/** The files `rule` reports, from one run over `files`. */
function reported(files: Record<string, string>, rule: string): Set<string> {
  const { diagnostics } = lintCopies(files);
  return new Set(diagnostics.filter((d) => d.category === rule).map((d) => d.path));
}

describe("restricted imports", () => {
  const refused: Record<string, string> = {
    "packages/service/src/zz_adapter.ts": 'import "@ofrecord/adapter-local";\n',
    "packages/service/src/zz_helpers.ts": 'import "@ofrecord/db/testing";\n',
    "packages/service/src/zz_vitest.ts": 'import "vitest";\n',
    "packages/service/src/zz_fixtures.ts": 'import "@ofrecord/engine/fixtures/purchase-request";\n',
    "packages/service/src/zz_fixtures_more.ts":
      'import "@ofrecord/engine/fixtures/subrecipient";\n',
    "apps/api/src/zz_adapter.ts": 'import "@ofrecord/adapter-local";\n',
    "apps/api/src/zz_helpers.ts": 'import "@ofrecord/service/testing";\n',
    "apps/web/src/zz_ui_testing.ts": 'import "@ofrecord/ui/testing/colours";\n',
    "apps/api/src/zz_ui.ts": 'import "@ofrecord/ui/classes/button";\n',
    "apps/api/src/zz_ui_root.ts": 'import "@ofrecord/ui";\n',
    "packages/adapters/local/src/zz_helpers.ts": 'import "@ofrecord/ports/testing";\n',
    "packages/engine/src/zz_test_adapter.test.ts": 'import "@ofrecord/adapter-local";\n',
    // A browser test keeps the adapter rule while it may read test support.
    "apps/web/e2e/zz_adapter.spec.ts": 'import "@ofrecord/adapter-local";\n',
    // Test support by a relative path, as a directory, for a side effect, and dynamically.
    "packages/service/src/zz_support_from.ts": 'export * from "./testing";\n',
    "packages/service/src/zz_support_side.ts": 'import "./testing/harness.ts";\n',
    "packages/service/src/zz_support_dynamic.ts":
      'export const h = () => import("./testing/harness.ts");\n',
    "packages/service/src/zz_support_fixtures.ts":
      'export * from "../../engine/src/fixtures/index.ts";\n',
    // The web app's own alias for its test support.
    "apps/web/src/components/zz_leak.tsx": 'import { json } from "@/testing/fixtures";\n',
  };
  const allowed: Record<string, string> = {
    "apps/api/src/profile.ts": 'import "@ofrecord/adapter-local";\n',
    "packages/service/src/zz_support.test.ts": 'import "./testing/harness.ts";\n',
    "packages/service/src/testing/zz_more.ts": 'import "./harness.ts";\n',
    "apps/web/src/components/zz.stories.tsx": 'import { json } from "@/testing/fixtures";\n',
    "apps/web/src/testing/zz_more.ts": 'import { json } from "./fixtures.ts";\n',
    "apps/web/e2e/zz.spec.ts": 'import { seeds } from "../src/testing/stories.ts";\n',
    // The configuration only Storybook loads.
    "apps/web/.storybook/zz-preview.tsx": 'import { takeSeeds } from "../src/testing/stories";\n',
  };

  it("refuses each fixture and allows the profile loader, tests, browser tests, stories and their configuration, and test support", () => {
    const seen = reported({ ...refused, ...allowed }, "lint/style/noRestrictedImports");
    assert.deepEqual([...seen].sort(), Object.keys(refused).sort());
  });

  it("restates the test-helper group whole in every override for runtime code", () => {
    type Override = {
      includes: string[];
      linter?: {
        rules?: {
          style?: {
            noRestrictedImports?: {
              options: { patterns: { group: string[]; message: string }[] };
            };
          };
        };
      };
    };
    const { overrides } = JSON.parse(readFileSync("biome.json", "utf8")) as {
      overrides: Override[];
    };
    const runtime = overrides.filter(
      (o) => o.includes.includes("!**/*.test.ts") && o.linter?.rules?.style?.noRestrictedImports,
    );
    const groups = runtime.map(
      (o) =>
        o.linter?.rules?.style?.noRestrictedImports?.options.patterns.find((p) =>
          p.message.startsWith("Test helpers"),
        )?.group ?? [],
    );
    assert.ok(runtime.length >= 3, "the runtime overrides are found");
    // Biome replaces an option per file, so an override that overlaps another must restate it.
    const whole = [...new Set(groups.flat())].sort();
    for (const group of groups) assert.deepEqual([...group].sort(), whole);
  });
});

describe("import extensions", () => {
  it("refuses a relative import without `.ts` where Node runs the source", () => {
    const files = {
      "apps/api/src/zz_extension.ts": 'export * from "./caller";\n',
      "apps/api/src/caller.ts": "export const a = 1;\n",
      "packages/service/src/zz_extension.ts": 'export * from "./errors";\n',
      "packages/service/src/errors.ts": "export const b = 1;\n",
      "tools/zz_extension.ts": 'export * from "./lib/files";\n',
      "tools/lib/files.ts": "export const c = 1;\n",
      // ui is bundled, so it keeps bundler resolution.
      "packages/ui/src/zz_extension.ts": 'export * from "./lib";\n',
      "packages/ui/src/lib.ts": "export const d = 1;\n",
    };
    assert.deepEqual([...reported(files, "lint/correctness/useImportExtensions")].sort(), [
      "apps/api/src/zz_extension.ts",
      "packages/service/src/zz_extension.ts",
      "tools/zz_extension.ts",
    ]);
  });
});

describe("the pure engine", () => {
  it("refuses a Node module and an I/O global in engine source, not in its tests or fixtures", () => {
    const files = {
      "packages/engine/src/zz_fs.ts":
        'import { readFileSync } from "node:fs";\nexport const f = readFileSync;\n',
      "packages/engine/src/zz_fetch.ts": 'export const f = () => fetch("https://example.com");\n',
      "packages/engine/src/zz_env.ts": "export const e = process.env.HOME;\n",
      "packages/engine/src/zz_log.ts": 'export const l = () => console.log("x");\n',
      "packages/engine/src/zz_fs.test.ts":
        'import { readFileSync } from "node:fs";\nexport const f = readFileSync;\n',
      "packages/engine/src/fixtures/zz_env.ts": "export const e = process.env.HOME;\n",
      "packages/service/src/zz_env.ts": "export const e = process.env.HOME;\n",
    };
    const { diagnostics } = lintCopies(files);
    const seen = new Set(
      diagnostics
        .filter((d) =>
          ["lint/correctness/noNodejsModules", "lint/style/noRestrictedGlobals"].includes(
            d.category,
          ),
        )
        .map((d) => d.path),
    );
    assert.deepEqual([...seen].sort(), [
      "packages/engine/src/zz_env.ts",
      "packages/engine/src/zz_fetch.ts",
      "packages/engine/src/zz_fs.ts",
      "packages/engine/src/zz_log.ts",
    ]);
  });
});

describe("import cycles", () => {
  it("follows type-only imports", () => {
    const files = {
      "packages/service/src/zz_cycle_a.ts":
        'import type { B } from "./zz_cycle_b.ts";\nexport type A = { b?: B };\n',
      "packages/service/src/zz_cycle_b.ts":
        'import type { A } from "./zz_cycle_a.ts";\nexport type B = { a?: A };\n',
    };
    assert.equal(reported(files, "lint/suspicious/noImportCycles").size, 2);
  });
});

describe("the banned word", () => {
  /** Each fixture line, and whether a plugin refuses it. */
  const lines: Record<string, { head: string; lines: [string, boolean][]; tail: string }> = {
    "packages/service/src/zz_banned.ts": {
      head: "export const lines = [",
      lines: (
        [
          ['"The next step is approval."', true],
          ['"Three Steps remain."', true],
          ['"A multi-step form."', true],
          [`\`Step-by-step help for ${"$"}{"you"}.\``, true],
          ['"requires_step"', true],
          ['"step-Two"', true],
          ['"step-A"', true],
          ['"It went stepwise, by a footstep, with a stepparent."', false],
          ['"The stepper shows progress."', false],
          ['"step-2 mt-4"', false],
          ['"/api/v1/step"', false],
          ['"md:step"', false],
        ] as [string, boolean][]
      ).map(([line, refused]) => [`  ${line},`, refused]),
      tail: "];",
    },
    "packages/service/src/zz_banned_types.ts": {
      head: "export type Kinds = {",
      lines: [
        ['  kind: "steps" | "other";', true],
        ['  "next step": 1;', true],
        ["  other: 2;", false],
      ],
      tail: "};",
    },
    "packages/adapters/teams/src/zz_card.ts": {
      head: "export const card = [",
      lines: [['  "Approve the next step",', true]],
      tail: "];",
    },
    "packages/schemas/src/zz_banned.ts": {
      head: "export const shape = {",
      lines: [
        ["  next_step: 1,", true],
        ["  stepCount: 2,", true],
        ["  step,", true],
        ['  "next_step": 5,', true],
        ["  footstep: 3,", false],
        ["  stepwise: 4,", false],
      ],
      tail: "};",
    },
    "apps/web/src/zz_banned.tsx": {
      head: "export const A = () => (<>",
      lines: [
        ["  <p>The next step is approval.</p>", true],
        ["  <p>Footstep</p>", false],
      ],
      tail: "</>);",
    },
  };

  it("refuses exactly the lines that use it, in every package's source, once each", () => {
    const files: Record<string, string> = {
      // A test may say it.
      "packages/service/src/zz_banned.test.ts": 'export const s = "the next step";\n',
    };
    const expected: string[] = [];
    for (const [file, { head, lines: body, tail }] of Object.entries(lines)) {
      files[file] = [head, ...body.map(([line]) => line), tail, ""].join("\n");
      body.forEach(([, refused], i) => {
        if (refused) expected.push(`${file}:${i + 2}`);
      });
    }
    const refused = lintCopies(files)
      .diagnostics.filter((d) => d.category === "plugin")
      .map((d) => `${d.path}:${d.line}`);
    assert.deepEqual(refused.sort(), expected.sort());
  });
});

describe("the complexity limit", () => {
  it("fails CI on a function over 15", () => {
    const ifs = Array.from(
      { length: 8 },
      (_, i) => `    if (x > ${i}) { if (x % 2) n++; else n--; }`,
    );
    const { status, diagnostics } = lintCopies(
      {
        "packages/service/src/zz_complex.ts": `export function complex(xs: number[]): number {\n  let n = 0;\n  for (const x of xs) {\n${ifs.join("\n")}\n  }\n  return n;\n}\n`,
      },
      ["--error-on-warnings", "--only=complexity/noExcessiveCognitiveComplexity"],
    );
    assert.equal(status, 1);
    assert.equal(diagnostics.length, 1);
  });
});
