/**
 * The rules biome.json itself decides, proved on fixtures linted at their real relative paths in a
 * temporary repository (tools/lib/biome.ts): the restricted imports of each override, test support
 * imported only by tests and stories, the `.ts` extension where Node runs the source, import
 * cycles type-only imports included, the engine's purity, the glossary's banned word as two
 * GritQL plugins, and the complexity limit failing CI. Biome's own detection is Biome's to test;
 * these hold the configuration.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { operationTitle } from "../packages/schemas/src/operation-text.ts";
import { operations } from "../packages/schemas/src/operations.ts";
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
    "packages/service/src/zz_fixtures_more.ts": 'import "@ofrecord/engine/fixtures/samples";\n',
    "apps/api/src/zz_adapter.ts": 'import "@ofrecord/adapter-local";\n',
    "apps/api/src/zz_helpers.ts": 'import "@ofrecord/service/testing";\n',
    "apps/web/src/zz_ui_testing.ts": 'import "@ofrecord/ui/testing/colours";\n',
    "apps/api/src/zz_ui.ts": 'import "@ofrecord/ui/components/button";\n',
    "apps/api/src/zz_ui_root.ts": 'import "@ofrecord/ui";\n',
    "apps/api/src/zz_react.ts": 'import "react";\n',
    "apps/api/src/zz_react_dom.ts": 'import "react-dom/server";\n',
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
    // The page-style generator renders the design system's components with React at test time.
    "apps/api/src/testing/zz_react.ts": 'import "react";\n',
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

  it("refuses React in the profile loader and the adapters, whose override restates the API's groups", () => {
    const files = {
      "apps/api/src/profile.ts": 'import "react";\n',
      "packages/adapters/local/src/zz_react.ts": 'import "react-dom/server";\n',
    };
    assert.deepEqual(
      [...reported(files, "lint/style/noRestrictedImports")].sort(),
      Object.keys(files).sort(),
    );
  });

  it("lets packages/db read only schemas' plain lists, in its tests too, and keeps its other rules (quality schemas D-6)", () => {
    const refusedInDb: Record<string, string> = {
      "packages/db/src/zz_schemas.ts": 'import "@ofrecord/schemas";\n',
      "packages/db/src/zz_contracts.ts": 'import "@ofrecord/schemas/contracts/inbox";\n',
      "packages/db/src/zz_meetings.ts": 'import "@ofrecord/schemas/meetings";\n',
      "packages/db/src/zz_zod.ts": 'import "zod";\n',
      "packages/db/src/zz_zod_mini.ts": 'import "zod/mini";\n',
      "packages/db/src/zz_schemas.test.ts": 'import "@ofrecord/schemas/meetings";\n',
      "packages/db/src/testing/zz_zod.ts": 'import "zod";\n',
      // The rules every package's runtime code and tests keep, which db's own overrides restate.
      "packages/db/src/zz_adapter.ts": 'import "@ofrecord/adapter-local";\n',
      "packages/db/src/zz_support.ts": 'import "./testing/x.ts";\n',
      "packages/db/src/zz_adapter.test.ts": 'import "@ofrecord/adapter-local";\n',
    };
    const allowedInDb: Record<string, string> = {
      "packages/db/src/zz_lists.ts":
        'import "@ofrecord/schemas/lists";\nimport "@ofrecord/schemas/context";\nimport "@ofrecord/schemas/page-text";\nimport "@ofrecord/schemas/uuid";\n',
      "packages/db/src/zz.test.ts": 'import "./testing/x.ts";\nimport "@ofrecord/schemas/lists";\n',
      "packages/db/src/testing/zz_lists.ts": 'import "@ofrecord/schemas/uuid";\n',
    };
    const seen = reported({ ...refusedInDb, ...allowedInDb }, "lint/style/noRestrictedImports");
    assert.deepEqual([...seen].sort(), Object.keys(refusedInDb).sort());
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
      "packages/engine/src/zz_timer.ts": "export const t = () => setTimeout(() => 0, 1);\n",
      "packages/engine/src/zz_fs.test.ts":
        'import { readFileSync } from "node:fs";\nexport const f = readFileSync;\n',
      "packages/engine/src/fixtures/zz_env.ts": "export const e = process.env.HOME;\n",
      "packages/service/src/zz_env.ts": "export const e = process.env.HOME;\n",
    };
    const refused = new Set(
      lintCopies(files)
        .diagnostics.filter((d) =>
          ["lint/correctness/noNodejsModules", "lint/style/noRestrictedGlobals"].includes(
            d.category,
          ),
        )
        .map((d) => d.path),
    );
    assert.deepEqual([...refused].sort(), [
      "packages/engine/src/zz_env.ts",
      "packages/engine/src/zz_fetch.ts",
      "packages/engine/src/zz_fs.ts",
      "packages/engine/src/zz_log.ts",
      "packages/engine/src/zz_timer.ts",
    ]);
  });
});

describe("an order by locale", () => {
  it("refuses localeCompare in product source, the web app's included, not in tests, test support, the design system, or the web app's one order by name", () => {
    const sorts = "export const s = (x: string[]) => x.sort((a, b) => a.localeCompare(b));\n";
    const files = {
      "packages/engine/src/zz_sort.ts": sorts,
      "packages/adapters/teams/src/zz_sort.ts": sorts,
      "apps/api/src/zz_sort.ts": sorts,
      "packages/service/src/zz_sort.test.ts": sorts,
      "packages/ports/src/testing/zz_sort.ts": sorts,
      "packages/ui/src/lib/zz_sort.ts": sorts,
      "packages/service/src/zz_sort_optional.ts":
        "export const s = (x: (string | undefined)[]) => x.sort((a, b) => a?.localeCompare(b ?? '') ?? 0);\n",
      "packages/service/src/zz_sort_collator.ts":
        "export const s = (x: string[]) => x.sort(new Intl.Collator('en').compare);\n",
      "apps/web/src/zz_sort.ts": sorts,
      "apps/web/src/zz_sort.test.ts": sorts,
      "apps/web/src/lib/order.ts":
        "export const s = (x: string[]) => x.sort(new Intl.Collator('en').compare);\n",
    };
    const refused = lintCopies(files)
      .diagnostics.filter((d) => d.category === "plugin")
      .map((d) => d.path);
    assert.deepEqual(refused.sort(), [
      "apps/api/src/zz_sort.ts",
      "apps/web/src/zz_sort.ts",
      "packages/adapters/teams/src/zz_sort.ts",
      "packages/engine/src/zz_sort.ts",
      "packages/service/src/zz_sort_collator.ts",
      "packages/service/src/zz_sort_optional.ts",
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

describe("React's rules", () => {
  it("turns Biome's React rules on for the web app and the ui package", () => {
    // A hook called under a condition, and a list's elements without keys.
    const hookUnderIf =
      'import { useState } from "react";\nexport function Z({ on }: { on: boolean }) {\n  if (on) useState(0);\n  return null;\n}\n';
    const keyless =
      "export const Z = ({ xs }: { xs: string[] }) => <ul>{xs.map((x) => <li>{x}</li>)}</ul>;\n";
    const files = {
      "apps/web/src/components/zz_hook.tsx": hookUnderIf,
      "apps/web/src/components/zz_keys.tsx": keyless,
      "packages/ui/src/components/zz_hook.tsx": hookUnderIf,
      "packages/ui/src/components/zz_keys.tsx": keyless,
    };
    assert.deepEqual([...reported(files, "lint/correctness/useHookAtTopLevel")].sort(), [
      "apps/web/src/components/zz_hook.tsx",
      "packages/ui/src/components/zz_hook.tsx",
    ]);
    assert.deepEqual([...reported(files, "lint/correctness/useJsxKeyInIterable")].sort(), [
      "apps/web/src/components/zz_keys.tsx",
      "packages/ui/src/components/zz_keys.tsx",
    ]);
  });
});

describe("the banned word in API fields", () => {
  // On screen a process's parts are "steps" (owner, 23 October 2026); the versioned API's fields
  // keep the model's noun, so only a property name in packages/schemas is refused.
  const files: Record<string, string> = {
    "packages/schemas/src/zz_banned.ts": [
      "export const shape = {",
      "  next_step: 1,",
      "  stepCount: 2,",
      "  step,",
      '  "next_step": 5,',
      "  footstep: 3,",
      "  stepwise: 4,",
      "};",
      "",
    ].join("\n"),
    "packages/service/src/zz_allowed.ts": 'export const s = "The next step is approval.";\n',
    "apps/web/src/zz_allowed.tsx": "export const A = () => <p>Three steps remain.</p>;\n",
  };

  it("refuses the word in a schema's property names, and allows it in sentences", () => {
    const refused = lintCopies(files)
      .diagnostics.filter((d) => d.category === "plugin")
      .map((d) => `${d.path}:${d.line}`);
    assert.deepEqual(refused.sort(), [
      "packages/schemas/src/zz_banned.ts:2",
      "packages/schemas/src/zz_banned.ts:3",
      "packages/schemas/src/zz_banned.ts:4",
      "packages/schemas/src/zz_banned.ts:5",
    ]);
  });
});

describe("the interaction standard's lints", () => {
  /** Each fixture, by the path it is linted at, and whether a plugin refuses it. */
  const fixtures: [string, string, boolean][] = [
    ["apps/web/src/zz_confirm.tsx", 'export const a = () => window.confirm("Sure?");\n', true],
    [
      "apps/web/src/zz_own_confirm.tsx",
      "export const a = (confirm: () => void) => confirm();\n",
      false,
    ],
    ["apps/web/src/zz_file_ui.tsx", 'export const A = () => <Input type="file" />;\n', true],
    [
      "apps/web/src/zz_file_open.tsx",
      'export const A = () => <input type="file"></input>;\n',
      true,
    ],
    ["apps/web/src/zz_file_braces.tsx", 'export const A = () => <input type={"file"} />;\n', true],
    [
      "apps/web/src/components/settings/zz_confirm_braces.tsx",
      'export const A = () => <button type="button">{"Confirm"}</button>;\n',
      true,
    ],
    [
      "apps/api/src/zz_zoom.ts",
      'export const meta = "width=device-width, maximum-scale=1";\n',
      true,
    ],
    ["apps/web/src/zz_file.tsx", 'export const A = () => <input type="file" />;\n', true],
    [
      "apps/web/src/zz_files.tsx",
      'export const A = () => <input type="file" multiple />;\n',
      false,
    ],
    [
      "apps/web/src/zz_toast.tsx",
      'import { Toast } from "@ofrecord/ui/components/toast";\nexport { Toast };\n',
      true,
    ],
    [
      "apps/web/src/lib/toasts.ts",
      'import { Toast } from "@ofrecord/ui/components/toast";\nexport { Toast };\n',
      false,
    ],
    [
      "apps/web/src/components/zz_fold.tsx",
      'import { useSidebar } from "@ofrecord/ui/components/sidebar";\nexport { useSidebar };\n',
      true,
    ],
    [
      "apps/web/src/components/shell/zz_fold.tsx",
      'import { useSidebar } from "@ofrecord/ui/components/sidebar";\nexport { useSidebar };\n',
      false,
    ],
    [
      "apps/web/src/components/shell/zz_toast.tsx",
      'import { Toast } from "@ofrecord/ui/components/toast";\nexport { Toast };\n',
      true,
    ],
    [
      "apps/web/src/components/zz_dialog.tsx",
      'import { Dialog } from "@ofrecord/ui/components/dialog";\nexport { Dialog };\n',
      true,
    ],
    [
      "apps/web/src/components/shell/zz_popover.tsx",
      'import { Popover } from "@ofrecord/ui/components/popover";\nexport { Popover };\n',
      true,
    ],
    [
      "apps/web/src/components/zz_sheet.tsx",
      'import { Sheet } from "@ofrecord/ui/components/sheet";\nexport { Sheet };\n',
      true,
    ],
    [
      "apps/web/src/components/zz_alert.tsx",
      'import { AlertDialog } from "@ofrecord/ui/components/alert-dialog";\nexport { AlertDialog };\n',
      true,
    ],
    [
      "apps/web/src/components/layers.tsx",
      'import { Sheet } from "@ofrecord/ui/components/sheet";\nexport { Sheet };\n',
      false,
    ],
    [
      "apps/web/src/components/zz_menu.tsx",
      'import { DropdownMenu } from "@ofrecord/ui/components/dropdown-menu";\nexport { DropdownMenu };\n',
      false,
    ],
    [
      "apps/web/src/components/settings/zz_confirm.tsx",
      'export const A = () => <button type="button">Confirm</button>;\n',
      true,
    ],
    [
      "apps/web/src/components/zz_confirm_elsewhere.tsx",
      'export const A = () => <button type="button">Confirm</button>;\n',
      false,
    ],
  ];

  it("refuse native dialogs, a zoom lock, a single-file input, a toast or sidebar import outside their owners, a raw layer outside the shared layers, and Confirm in settings", () => {
    const refused = new Set(
      lintCopies(Object.fromEntries(fixtures.map(([path, source]) => [path, source])))
        .diagnostics.filter((d) => d.category === "plugin" && d.severity === "error")
        .map((d) => d.path),
    );
    assert.deepEqual(
      [...refused].sort(),
      fixtures
        .filter(([, , bad]) => bad)
        .map(([path]) => path)
        .sort(),
    );
  });

  it("refuse the browser's own confirm, alert and prompt called bare, but not a name of the same spelling", () => {
    const refused = reported(
      {
        "apps/web/src/zz_bare.tsx": 'export const a = () => confirm("Sure?");\n',
        "apps/web/src/zz_alert.tsx": 'export const a = () => alert("Done");\n',
        "apps/web/src/zz_bound.tsx": "export const a = (confirm: () => void) => confirm();\n",
      },
      "lint/style/noRestrictedGlobals",
    );
    assert.deepEqual([...refused].sort(), [
      "apps/web/src/zz_alert.tsx",
      "apps/web/src/zz_bare.tsx",
    ]);
  });

  it("fail where hover or focus sets state", () => {
    const { diagnostics } = lintCopies({
      "apps/web/src/components/zz_hover.tsx":
        "export const A = ({ setOpen }: { setOpen: (o: boolean) => void }) => (\n  <div onMouseEnter={() => setOpen(true)} />\n);\n",
    });
    const said = diagnostics.filter((d) => d.category === "plugin");
    assert.equal(said.length, 1);
    assert.equal(said[0]?.severity, "error");
  });

  it("list in biome.json only the files that still break them, so the list only shrinks", () => {
    const config = readFileSync(new URL("../biome.json", import.meta.url), "utf8");
    const listed = (plugin: string) => {
      const override = config.split("\n    {").find((o) => o.includes(`${plugin}.grit`)) ?? "";
      return [...override.matchAll(/"!(apps\/web\/src\/[^"*]+\.tsx?)"/g)].map((m) => m[1] ?? "");
    };
    const still: Record<string, RegExp> = {
      "file-input-multiple": /type="file"(?![^>]*\bmultiple\b)/,
    };
    // Lists emptied: the rule now holds in every file (settings-confirm, p2-settings' calendar).
    for (const plugin of ["settings-confirm"]) {
      assert.ok(config.includes(`${plugin}.grit`), `${plugin} still runs`);
      assert.deepEqual(listed(plugin), [], `${plugin} lists no file`);
    }
    for (const [plugin, breaks] of Object.entries(still)) {
      const files = listed(plugin);
      assert.ok(files.length > 0, `${plugin} lists the files that still break it`);
      for (const file of files) {
        const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
        assert.match(source, breaks, `${file} no longer breaks ${plugin}: take it off the list`);
      }
    }
  });
});

describe("a plural written by hand (quality sweep A-9)", () => {
  it("refuses a word chosen by === 1 or !== 1 inside a template literal in the web app, and passes the shared helpers, other wordings, tests and stories", () => {
    const hand = `export const s = (n: number) => \`\${n} \${n === 1 ? "case" : "cases"} left\`;\n`;
    const files = {
      "apps/web/src/zz_plural.ts": hand,
      "apps/web/src/zz_plural_not.ts": `export const s = (n: number) => \`Saving re-checks \${n !== 1 ? \`\${n} cases\` : "the case"}.\`;\n`,
      "apps/web/src/zz_counted.ts": `import { counted } from "./lib/format";\nexport const s = (n: number) => \`\${counted(n, "case")} left\`;\n`,
      "apps/web/src/zz_wording.ts": `import { counted } from "./lib/format";\nexport const s = (n: number) => \`on \${n === 1 ? "the page" : counted(n, "page")}\`;\n`,
      "apps/web/src/zz_plain.ts": 'export const s = (n: number) => (n === 1 ? "case" : "cases");\n',
      "apps/web/src/zz_plural.test.ts": hand,
      "apps/web/src/zz_plural.stories.tsx": hand,
      "packages/service/src/zz_plural.ts": hand,
    };
    assert.deepEqual([...reported(files, "plugin")].sort(), [
      "apps/web/src/zz_plural.ts",
      "apps/web/src/zz_plural_not.ts",
    ]);
  });
});

describe("browser storage outside its owners (quality web-5a2, 6)", () => {
  /** What either form of the rule reports: the bare global (Biome names it), and the global's member. */
  const refusedIn = (files: Record<string, string>) => {
    const { diagnostics } = lintCopies(files);
    return diagnostics.filter(
      (d) =>
        (d.category === "plugin" && d.message.includes("remembered.ts")) ||
        (d.category === "lint/style/noRestrictedGlobals" &&
          /\b(localStorage|sessionStorage|indexedDB)\b/.test(d.message)),
    );
  };
  const both =
    'export const a = () => [localStorage.getItem("k"), window.sessionStorage.getItem("k")];\n';

  it("refuses localStorage, sessionStorage and indexedDB, bare or on the global, in the web app and the ui package, and passes their two owners, tests, stories, test support, other packages, a string, a local and a property", () => {
    const hits = {
      "apps/web/src/zz_store.ts": 'export const a = () => localStorage.setItem("k", "v");\n',
      "apps/web/src/zz_window.ts": 'export const a = () => window.sessionStorage.getItem("k");\n',
      "apps/web/src/zz_idb.ts": 'export const a = () => indexedDB.open("db");\n',
      "apps/web/src/zz_global.ts": "export const a = () => globalThis.localStorage.clear();\n",
      "apps/web/src/zz_self.ts": 'export const a = () => self.indexedDB.open("db");\n',
      "apps/web/src/zz_typeof.ts": 'export const a = typeof localStorage !== "undefined";\n',
      "apps/web/src/zz_typeof_window.ts":
        'export const a = typeof window.sessionStorage !== "undefined";\n',
      "packages/ui/src/lib/zz_store.ts": 'export const a = () => localStorage.getItem("k");\n',
      "apps/web/src/zz_optional.ts": 'export const a = () => window?.localStorage.getItem("k");\n',
      "apps/web/src/zz_destructured.ts":
        'const { sessionStorage } = window;\nexport const a = () => sessionStorage.getItem("k");\n',
      "apps/web/src/zz_default_view.ts":
        'export const a = () => document.defaultView?.localStorage.getItem("k");\n',
    };
    const misses = {
      "apps/web/src/lib/remembered.ts": both,
      "apps/web/src/lib/theme.ts": both,
      "apps/web/src/zz_store.test.ts": both,
      "apps/web/src/zz_store.stories.tsx": both,
      "apps/web/src/testing/zz_store.ts": both,
      "packages/service/src/zz_store.ts": both,
      "apps/web/src/zz_text.ts": 'export const a = "localStorage";\n',
      "apps/web/src/zz_local.ts":
        'const localStorage = new Map<string, string>();\nexport const a = () => localStorage.get("k");\n',
      "apps/web/src/zz_property.ts":
        "export const a = (cache: { localStorage: string }) => cache.localStorage;\n",
    };
    const refused = refusedIn({ ...hits, ...misses });
    assert.deepEqual([...new Set(refused.map((d) => d.path))].sort(), Object.keys(hits).sort());
    for (const d of refused) assert.equal(d.severity, "error");
  });

  it("keeps refusing the browser's own dialogs in a web file the storage rule covers", () => {
    const { diagnostics } = lintCopies({
      "apps/web/src/zz_dialog_and_store.ts":
        'export const a = () => confirm("Sure?") && localStorage.getItem("k");\n',
    });
    const said = diagnostics
      .filter((d) => d.category === "lint/style/noRestrictedGlobals")
      .map((d) => d.message);
    assert.equal(said.length, 2);
    assert.ok(said.some((m) => /\bconfirm\b/.test(m)));
    assert.ok(said.some((m) => /\blocalStorage\b/.test(m)));
  });
});

describe("a timed re-read (quality web-5b, A-5)", () => {
  const refusedIn = (files: Record<string, string>) =>
    lintCopies(files).diagnostics.filter(
      (d) => d.category === "plugin" && d.message.includes("refetch-interval"),
    );

  it("refuses refetchInterval and refetchIntervalInBackground in the web app and the ui package, written any way, a computed key included, and passes other packages, a string and a property read", () => {
    const hits = {
      "apps/web/src/zz_poll.ts": 'export const o = { queryKey: ["a"], refetchInterval: 5_000 };\n',
      "apps/web/src/zz_poll_fn.ts":
        "export const o = { refetchInterval: (q: { state: unknown }) => (q.state ? 1 : false) };\n",
      "apps/web/src/zz_poll_background.ts":
        "export const o = { refetchIntervalInBackground: true };\n",
      "apps/web/src/zz_poll_quoted.ts": 'export const o = { "refetchInterval": 1 };\n',
      "apps/web/src/zz_poll_computed.ts": 'export const o = { ["refetchInterval"]: 1 };\n',
      "apps/web/src/zz_poll_computed_template.ts":
        "export const o = { [`refetchIntervalInBackground`]: true };\n",
      "apps/web/src/zz_poll_shorthand.ts":
        "const refetchInterval = 1;\nexport const o = { refetchInterval };\n",
      "apps/web/src/zz_poll.test.ts": "export const o = { refetchInterval: 1 };\n",
      "apps/web/src/zz_poll.stories.tsx": "export const o = { refetchInterval: 1 };\n",
      "packages/ui/src/lib/zz_poll.ts": "export const o = { refetchInterval: 1 };\n",
    };
    const misses = {
      "packages/service/src/zz_poll.ts": "export const o = { refetchInterval: 1 };\n",
      "apps/web/src/zz_text.ts": 'export const a = "refetchInterval";\n',
      "apps/web/src/zz_read.ts":
        "export const a = (o: { refetchInterval?: number }) => o.refetchInterval;\n",
    };
    const refused = refusedIn({ ...hits, ...misses });
    assert.deepEqual([...new Set(refused.map((d) => d.path))].sort(), Object.keys(hits).sort());
    for (const d of refused) assert.equal(d.severity, "error");
  });
});

describe("a ref written while drawing (quality web-11b)", () => {
  it("refuses a ref written while a component or hook draws, in the web app and the ui package, and passes one written in an effect, a handler, a callback, a nested helper, a class, tests, stories and test support", () => {
    // Each line that ends `// hit` is the one refused; every other line passes.
    const hits = {
      "apps/web/src/zz_component.tsx":
        "export function Row(p: { r: { current: number } }) {\n  p.r.current = 1; // hit\n  return null;\n}\n",
      "apps/web/src/zz_hook_if.ts":
        "export function useLast(r: { current: number }, n: number) {\n  if (n > 0) {\n    r.current = n; // hit\n  }\n}\n",
      "apps/web/src/zz_arrow.tsx":
        "export const Count = (p: { r: { current: number } }) => {\n  p.r.current += 1; // hit\n  return null;\n};\n",
      "apps/web/src/zz_memo.tsx":
        'import { memo } from "react";\nexport const Row = memo(function Row(p: { r: { current: number } }) {\n  p.r.current = 2; // hit\n  return null;\n});\n',
      "apps/web/src/zz_forward.tsx":
        'import { forwardRef } from "react";\nexport const Field = forwardRef((p: { r: { current: number } }, _ref) => {\n  p.r.current = 3; // hit\n  return null;\n});\n',
      "apps/web/src/zz_use_memo.ts":
        'import { useMemo } from "react";\nexport function zz(r: { current: number }) {\n  return useMemo(() => {\n    r.current = 4; // hit\n    return 1;\n  }, [r]);\n}\n',
      "apps/web/src/zz_use_state.ts":
        'import { useState } from "react";\nexport function zz(r: { current: number }) {\n  return useState(() => {\n    r.current = 5; // hit\n    return 1;\n  });\n}\n',
      "apps/web/src/zz_use_reducer.ts":
        'import { useReducer } from "react";\nexport function zz(r: { current: number }) {\n  return useReducer((a: number) => a, 0, () => {\n    r.current = 6; // hit\n    return 0;\n  });\n}\n',
      "apps/web/src/zz_increment.ts":
        "export function useTick(r: { current: number }) {\n  ++r.current; // hit\n}\n",
      "apps/web/src/zz_two.ts":
        "export function useTwo(a: { current: number }, b: { current: number }) {\n  a.current = 1; // hit\n  b.current = 2; // hit\n}\n",
      "apps/web/src/zz_through.ts": [
        "export function useThrough(",
        "  list: { current: number[] },",
        "  seen: { current: Map<string, number> },",
        "  box: { current: { a: number } },",
        "  rows: { current: number[] },",
        ") {",
        "  list.current.push(1); // hit",
        '  seen.current.set("a", 1); // hit',
        "  box.current.a = 2; // hit",
        "  box.current.a += 1; // hit",
        "  delete rows.current[1]; // hit",
        "  rows.current[0] = 3; // hit",
        "}",
        "",
      ].join("\n"),
      "packages/ui/src/hooks/zz_ui.ts":
        "export function useUi(r: { current: number }) {\n  r.current = 7; // hit\n}\n",
    };
    const misses = {
      "apps/web/src/zz_effects.tsx": [
        'import { useEffect, useLayoutEffect, useMemo } from "react";',
        "export function Row(p: { r: { current: number }; list: { current: number[] } }) {",
        "  useLayoutEffect(() => {",
        "    p.r.current = 1;",
        "  });",
        "  useEffect(() => {",
        "    const t = setTimeout(() => {",
        "      p.r.current = 2;",
        "    }, 10);",
        "    return () => clearTimeout(t);",
        "  });",
        "  function set() {",
        "    p.r.current = 3;",
        "    p.list.current.push(3);",
        "  }",
        "  const later = useMemo(() => () => {",
        "    p.r.current = 4;",
        "  }, [p.r]);",
        "  const o = { m() { p.r.current = 5; } };",
        '  return <button type="button" onClick={() => { p.r.current = 6; set(); later(); o.m(); }} />;',
        "}",
        "",
      ].join("\n"),
      "apps/web/src/zz_reducer.ts":
        'import { useReducer } from "react";\nexport function useZz(r: { current: number }) {\n  return useReducer((a: number) => {\n    r.current = a;\n    return a;\n  }, 0);\n}\n',
      "apps/web/src/zz_class.ts":
        "export class Store {\n  r = { current: 0 };\n  bump() {\n    this.r.current = 1;\n  }\n}\n",
      "apps/web/src/zz_helper.ts":
        "export function helper(r: { current: number }) {\n  r.current = 1;\n}\n",
      "apps/web/src/zz.test.tsx":
        "export function Row(r: { current: number }) {\n  r.current = 1;\n}\n",
      "apps/web/src/zz.stories.tsx":
        "export function Row(r: { current: number }) {\n  r.current = 1;\n}\n",
      "apps/web/src/testing/zz.tsx":
        "export function Row(r: { current: number }) {\n  r.current = 1;\n}\n",
    };
    const refused = lintCopies({ ...hits, ...misses }).diagnostics.filter(
      (d) => d.category === "plugin" && d.message.includes("ref-in-render"),
    );
    const expected = Object.entries(hits).flatMap(([path, text]) =>
      text.split("\n").flatMap((line, i) => (line.endsWith("// hit") ? [`${path}:${i + 1}`] : [])),
    );
    assert.deepEqual(refused.map((d) => `${d.path}:${d.line}`).sort(), expected.sort());
    for (const d of refused) assert.equal(d.severity, "error");
  });
});

describe("the internal words (interaction standard CP-1)", () => {
  /** docs/glossary.md's Internal words table: each row's forms the lint refuses, and what to say. */
  const rows = () => {
    const glossary = readFileSync(new URL("../docs/glossary.md", import.meta.url), "utf8");
    const table = glossary.split("### Internal words")[1]?.split("\n\n")[2] ?? "";
    return table
      .split("\n")
      .slice(2)
      .map((line) => line.split("|").map((cell) => cell.trim()))
      .map(([, , say = "", forms = ""]) => ({ say, forms: forms.split(", ") }));
  };

  it("lists in the plugin exactly the forms the glossary's table lists", () => {
    const plugin = readFileSync(new URL("./biome/internal-words.grit", import.meta.url), "utf8");
    const words = /\(\?i:([^)]*)\)/.exec(plugin)?.[1]?.split("|") ?? [];
    const labels = /Take/.test(plugin) ? ["Take"] : [];
    const forms = rows().flatMap((row) => row.forms);
    // Each regular-expression form the plugin lists stands for one form of the table, and back.
    const expanded = words.flatMap((w) =>
      w.endsWith("s?") ? [w.slice(0, -2), `${w.slice(0, -2)}s`] : [w],
    );
    assert.deepEqual([...expanded, ...labels].sort(), [...forms].sort());
  });

  it("titles every operation without a form the table lists, as people read the titles (final review S10)", () => {
    const forms = rows().flatMap((r) => r.forms);
    const said = Object.keys(operations)
      .map((name) => [name, operationTitle(name)] as const)
      .filter(([, title]) =>
        // A title starts with its capital, so a form is matched in either case but "Take", a label's.
        forms.some((form) => new RegExp(`\\b${form}\\b`, form === "Take" ? "" : "i").test(title)),
      );
    assert.deepEqual(said, []);
  });

  it("refuses every form the glossary's table lists, in copy, and passes what the table says instead", () => {
    const table = rows();
    assert.ok(table.length >= 10, "the glossary's table is read");
    const fixtures: [string, string, boolean][] = table.flatMap(({ say, forms }, i) => [
      ...forms.map((form, j): [string, string, boolean] => [
        `apps/web/src/zz_word_${i}_${j}.tsx`,
        form === "Take"
          ? 'export const A = () => <button type="button">Take</button>;\n'
          : `export const A = () => <p>Here is a ${form} for you.</p>;\n`,
        true,
      ]),
      [
        `apps/web/src/zz_say_${i}.ts`,
        `export const a = ${JSON.stringify(`Say ${say}.`)};\n`,
        false,
      ],
    ]);
    const engine: [string, string, boolean][] = [
      [
        "packages/engine/src/zz_sentence.ts",
        'export const a = "Name the requirement to add.";\n',
        true,
      ],
      [
        "packages/service/src/zz_notice.ts",
        'export const a = (n: string) => n + " or a requirement";\n',
        true,
      ],
      [
        "packages/schemas/src/zz_message.ts",
        'export const a = { message: "Choose a requirement." };\n',
        true,
      ],
      [
        "apps/web/src/zz_id.ts",
        'export const a = ["requirement", "add-requirement", "/requirements"];\n',
        false,
      ],
      [
        "packages/schemas/src/zz_described.ts",
        'export const a = { description: "Adds a requirement." };\n',
        true,
      ],
      [
        "apps/web/src/zz_placeholder.ts",
        'export const a = "Removing {requirement} {difference}";\n',
        false,
      ],
      [
        "packages/service/src/zz_sql.ts",
        "declare const sql: (s: TemplateStringsArray) => string;\nexport const a = sql`SELECT d.rationale FROM decisions d`;\n",
        false,
      ],
      [
        "packages/service/src/zz_error.ts",
        'export const a = new Error("No such requirement here.");\n',
        false,
      ],
      ["apps/web/src/zz_label.tsx", 'export const A = () => <h2>{"Requirements."}</h2>;\n', true],
      [
        "packages/schemas/src/zz_field.ts",
        'export const a = "The reason (`rationale`) is kept.";\n',
        false,
      ],
      [
        "apps/web/src/zz_route.ts",
        'export const a = "/projects/$projectSlug/requirements";\n',
        false,
      ],
      [
        "apps/web/src/zz_english.tsx",
        "export const A = () => <p>A binding decision, the evaluation criteria, and a claim.</p>;\n",
        false,
      ],
      [
        "apps/web/src/zz_sentence.test.ts",
        'export const a = "That requirement is gone.";\n',
        false,
      ],
    ];
    const all = [...fixtures, ...engine];
    const refused = new Set(
      lintCopies(Object.fromEntries(all.map(([path, source]) => [path, source])))
        .diagnostics.filter((d) => d.category === "plugin" && d.message.includes("internal word"))
        .map((d) => d.path),
    );
    assert.deepEqual(
      [...refused].sort(),
      all
        .filter(([, , bad]) => bad)
        .map(([path]) => path)
        .sort(),
    );
  });
});

describe("a promise nothing waits on", () => {
  it("must handle its rejection in the API and the service, which run as one process", () => {
    const source = (body: string) =>
      `export const f = (p: Promise<number>, g: (n: number) => void) => {\n  ${body}\n};\n`;
    const fixtures: [string, string, boolean][] = [
      ["apps/api/src/zz_floating.ts", source("void p.then(g);"), true],
      ["packages/service/src/zz_floating.ts", source("void p.then(g);"), true],
      ["apps/api/src/zz_both.ts", source("void p.then(g, () => {});"), false],
      ["apps/api/src/zz_caught.ts", source("void p.then(g).catch(() => {});"), false],
      ["apps/api/src/zz_floating.test.ts", source("void p.then(g);"), false],
    ];
    const refused = new Set(
      lintCopies(Object.fromEntries(fixtures.map(([path, text]) => [path, text])))
        .diagnostics.filter((d) => d.category === "plugin" && d.severity === "error")
        .map((d) => d.path),
    );
    assert.deepEqual(
      [...refused].sort(),
      fixtures
        .filter(([, , bad]) => bad)
        .map(([path]) => path)
        .sort(),
    );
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
