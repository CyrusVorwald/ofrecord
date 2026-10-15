/**
 * Proves the import rules in biome.json fire (Biome replaces override options per file, so an
 * overlapping override can silence another). Each fixture must produce its rule's diagnostic: the
 * restricted imports, and a relative import without its `.ts` extension where Node runs the source,
 * which typechecks and passes Vitest under bundler resolution but fails under Node. Since an
 * override restates the groups of the one it overlaps, every override for runtime code must carry
 * the test-helper group whole, which is checked first. Then proves `pnpm banned-words` refuses
 * exactly the fixture lines it should: the word, its plural, and its hyphenated compounds in text
 * and JSX, and an API field that contains it, but not a longer word, a class name, or a path; that
 * `pnpm test-support-imports` refuses a relative import of test support, that
 * `pnpm adapter-contracts` refuses a port factory that declares no return type and one typed as a
 * port that no test runs the contract on, and that tools/check-client.ts refuses a planted build
 * and passes a clean one. Last, proves knip reports an unused file, export, and dependency;
 * `pnpm quality` a clone, an unused ui module, and a complexity suppression its baseline does not
 * hold; Biome a function over the complexity limit; `pnpm size:report` a package past its allowance
 * and growth within it; and `pnpm tree:report` a production package swapped for another.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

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
/** Runs a command; its exit status and its output, stdout then stderr. */
const run = (command: string, ...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(command, args, { encoding: "utf8" });
  return { status, output: stdout + stderr };
};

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
  "apps/api/src/zz_selftest_adapter.ts": 'import "@ofrecord/adapter-local";\n',
  "apps/api/src/zz_selftest_helpers.ts": 'import "@ofrecord/service/testing";\n',
  "apps/web/src/zz_selftest_ui_testing.ts": 'import "@ofrecord/ui/testing/colours";\n',
  "apps/api/src/zz_selftest_ui.ts": 'import "@ofrecord/ui/classes/button";\n',
  "apps/api/src/zz_selftest_ui_root.ts": 'import "@ofrecord/ui";\n',
  "packages/adapters/local/src/zz_selftest_helpers.ts": 'import "@ofrecord/ports/testing";\n',
  "packages/engine/src/zz_selftest_test_adapter.test.ts": 'import "@ofrecord/adapter-local";\n',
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
const failures: string[] = [];
/** Writes each file, runs `fn`, and removes the files whatever happens. */
function planted<T>(files: Record<string, string>, fn: () => T): T {
  try {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    return fn();
  } finally {
    for (const file of Object.keys(files)) rmSync(file, { force: true });
  }
}
/** Rewrites a file in place, runs `fn`, and puts the file back whatever happens. */
function rewritten<T>(file: string, edit: (text: string) => string, fn: () => T): T {
  const text = readFileSync(file, "utf8");
  try {
    writeFileSync(file, edit(text));
    return fn();
  } finally {
    writeFileSync(file, text);
  }
}
/** Whether Biome reports `rule` on `file` as an error; a rule left at its default would only warn. */
const lintFails = (rule: string, file: string) => {
  const { status, output } = run("pnpm", "exec", "biome", "lint", `--only=${rule}`, file);
  return Boolean(status) && output.includes(rule.split("/")[1] as string);
};
planted({ ...restricted, ...extensionless }, () => {
  for (const { rule, fixtures } of rules)
    for (const file of Object.keys(fixtures))
      if (!lintFails(rule, file)) failures.push(`Import rule did not fire for ${file} (${rule})`);
});

/** One literal, or in `packages/schemas` one property, per line, and whether the scan refuses it. */
const bannedLines: Record<string, { head: string; lines: [string, boolean][]; tail: string }> = {
  "packages/service/src/zz_selftest_banned.ts": {
    head: "export const lines = [",
    lines: [
      ['"The next step is approval."', true],
      ['"Three Steps remain."', true],
      ['"A multi-step form."', true],
      // A template literal with a placeholder, which the scan reads in parts.
      [`\`Step-by-step help for ${"$"}{"you"}.\``, true],
      ['"requires_step"', true],
      ['"It went stepwise, by a footstep, with a stepparent."', false],
      ['"The stepper shows progress."', false],
      ['"step-2 mt-4"', false],
      ['"/api/v1/step"', false],
      ['"md:step"', false],
    ].map(([line, refused]) => [`  ${line},`, refused] as [string, boolean]),
    tail: "];",
  },
  "packages/schemas/src/zz_selftest_banned.ts": {
    head: "export const shape = {",
    lines: [
      ["  next_step: 1,", true],
      ["  stepCount: 2,", true],
      ["  step,", true],
      ["  footstep: 3,", false],
      ["  stepwise: 4,", false],
    ],
    tail: "};",
  },
  "apps/web/src/zz_selftest_banned.tsx": {
    head: "export const A = () => (<>",
    lines: [
      ["  <p>The next step is approval.</p>", true],
      ["  <p>Footstep</p>", false],
    ],
    tail: "</>);",
  },
};
const expected = new Set<string>();
const bannedFiles: Record<string, string> = {};
for (const [file, { head, lines, tail }] of Object.entries(bannedLines)) {
  bannedFiles[file] = [head, ...lines.map(([line]) => line), tail, ""].join("\n");
  for (const [i, [, bad]] of lines.entries()) if (bad) expected.add(`${file}:${i + 2}`);
}
const { output: bannedOutput } = planted(bannedFiles, () => run("node", "tools/banned-words.ts"));
const refused = new Set(
  [...bannedOutput.matchAll(/^(\S*zz_selftest_banned\.tsx?:\d+):/gm)].map((m) => m[1] as string),
);
const missed = [...expected].filter((l) => !refused.has(l));
const extra = [...refused].filter((l) => !expected.has(l));
if (missed.length || extra.length)
  failures.push(
    `banned-words did not refuse:\n  ${missed.join("\n  ") || "(none)"}\nand refused:\n  ${extra.join("\n  ") || "(none)"}`,
  );
/** Relative imports of test support: `from` a bare directory, for a side effect, and dynamic. */
const testSupport: Record<string, string> = {
  "packages/service/src/zz_selftest_testsupport_from.ts": 'export * from "./testing";\n',
  "packages/service/src/zz_selftest_testsupport_side.ts": 'import "./testing/harness.ts";\n',
  "packages/service/src/zz_selftest_testsupport_dynamic.ts":
    'export const h = () => import("./testing/harness.ts");\n',
};
const imports = planted(testSupport, () => run("node", "tools/test-support-imports.ts"));
const unseen = Object.keys(testSupport).filter((f) => !imports.output.includes(f));
if (!imports.status || unseen.length)
  failures.push(`test-support-imports passed ${unseen.join(", ")}`);

/**
 * A factory of a port that leaves its return type off, which the signature alone would skip, and
 * one typed as the port that no test runs the contract on.
 */
const factory = "packages/adapters/local/src/zz_selftest_factory.ts";
const typed = "packages/adapters/local/src/zz_selftest_typed.ts";
const contracts = planted(
  {
    [factory]: "export function zzSelftestStorage() {\n  return {};\n}\n",
    [typed]:
      'import type { StoragePort } from "@ofrecord/ports";\n\nexport function zzSelftestTypedStorage(): StoragePort {\n  return {} as StoragePort;\n}\n',
  },
  () => run("node", "tools/adapter-contracts.ts"),
);
if (!contracts.status || !contracts.output.includes(factory))
  failures.push("adapter-contracts passed a port factory with no return type");
if (!contracts.output.includes(`${typed}: zzSelftestTypedStorage returns StoragePort`))
  failures.push("adapter-contracts passed a typed port factory no test runs the contract on");

/** A build with zod, contract text, two outside origins, and no cmdk licence; and a clean one. */
const client = "tools/zz_selftest_client";
const description =
  /description:\s*"([^"]{20,})"/.exec(
    readFileSync("packages/schemas/src/contracts/cases.ts", "utf8"),
  )?.[1] ?? "";
const plantedLines = [
  "zz.js ships zod.",
  `zz.js ships contract text: "${description}"`,
  "zz.js names https://evil.example.",
  "zz.js names //evil.example.com.",
  "No built file carries cmdk's licence, which command-score.ts ports.",
];
const builds = {
  [`${client}/planted/zz.js`]: `ZodError;"${description}";"https://evil.example";"//evil.example.com";`,
  [`${client}/clean/zz.js`]:
    '/* Copyright (c) 2022 Paco Coursey. The above copyright notice and this permission notice shall be included */"https://react.dev";',
};
const [bad, good] = planted(builds, () =>
  ["planted", "clean"].map((build) => run("node", "tools/check-client.ts", `${client}/${build}`)),
);
rmSync(client, { recursive: true, force: true });
const missing = plantedLines.filter((line) => !bad?.output.includes(line));
if (bad?.status !== 1 || !description || missing.length)
  failures.push(`check-client passed the planted build: ${missing.join("; ")}`);
if (good?.status !== 0) failures.push(`check-client refused the clean build: ${good?.output}`);

/**
 * knip reads the engine's Vitest entries: an orphan file, an unused export, an unlisted import; and
 * with `includeEntryExports`, an export of a schemas module the package exports that nothing reads.
 */
const knipFixtures: Record<string, string> = {
  "packages/schemas/src/zz_selftest_entry.ts": "export const zzSelftestEntryUnused = 1;\n",
  "packages/engine/src/zz_selftest_orphan.ts": "export const orphan = 1;\n",
  "packages/engine/src/zz_selftest_exports.ts":
    "export const used = 1;\nexport const zzSelftestUnused = 2;\n",
  "packages/engine/src/zz_selftest_knip.test.ts":
    'import "zz-selftest-unlisted";\nimport { used } from "./zz_selftest_exports.ts";\n\nexport const read = used;\n',
};
/** Each issue lists its findings by kind. */
type KnipIssue = Record<"files" | "exports" | "unlisted" | "unresolved", { name: string }[]>;
// The binary itself: `pnpm exec` may print a banner before the JSON.
const knipArgs = [
  ...["--workspace", "@ofrecord/engine", "--workspace", "@ofrecord/schemas"],
  ...["--reporter", "json", "--no-exit-code"],
];
const knip = planted(
  knipFixtures,
  () =>
    (
      JSON.parse(spawnSync("node_modules/.bin/knip", knipArgs, { encoding: "utf8" }).stdout) as {
        issues: KnipIssue[];
      }
    ).issues,
);
const knipNames = (kind: keyof KnipIssue) => knip.flatMap((i) => i[kind].map((x) => x.name));
const knipMissed = [
  !knipNames("files").includes("packages/engine/src/zz_selftest_orphan.ts") && "the orphan file",
  !knipNames("exports").includes("zzSelftestUnused") && "the unused export",
  !knipNames("exports").includes("zzSelftestEntryUnused") && "the unused export of an entry",
  knipNames("exports").includes("used") && "(reported) the used export",
  ![...knipNames("unlisted"), ...knipNames("unresolved")].includes("zz-selftest-unlisted") &&
    "the unlisted import",
].filter(Boolean);
if (knipMissed.length) failures.push(`knip did not report:\n  ${knipMissed.join("\n  ")}`);

/**
 * `pnpm quality` refuses a clone of 50 tokens in the source but not in a test, a ui module nothing
 * imports, and modules that import each other; Biome refuses a function over the complexity limit
 * at error.
 */
const cloneBody = [
  "export function zzSelftestClone(items: { name: string; count: number }[]): string[] {",
  "  const out: string[] = [];",
  "  for (const item of items) {",
  "    if (item.count > 1) {",
  '      out.push(item.name + " (" + item.count + ")");',
  "    } else if (item.count === 1) {",
  "      out.push(item.name.toUpperCase());",
  "    } else {",
  '      out.push("no " + item.name);',
  "    }",
  "  }",
  "  return out.sort((a, b) => a.localeCompare(b));",
  "}",
  "",
].join("\n");
const complexity = "complexity/noExcessiveCognitiveComplexity";
const ifs = Array.from({ length: 8 }, (_, i) => `    if (x > ${i}) { if (x % 2) n++; else n--; }`);
const qualityFixtures: Record<string, string> = {
  "packages/service/src/zz_selftest_clone_a.ts": cloneBody,
  "packages/service/src/zz_selftest_clone_b.ts": cloneBody,
  "packages/service/src/zz_selftest_clone.test.ts": cloneBody,
  "packages/ui/src/components/zz-selftest-unused.tsx": "export const Unused = () => null;\n",
  "packages/service/src/zz_selftest_complex.ts": `export function zzSelftestComplex(xs: number[]): number {\n  let n = 0;\n  for (const x of xs) {\n${ifs.join("\n")}\n  }\n  return n;\n}\n`,
  "packages/service/src/zz_selftest_suppressed.ts":
    // Spelled in two parts, so this file holds no suppression of its own.
    `// biome-ignore lint/${complexity}: baseline\nexport function zzSelftestSuppressed(): void {}\n`,
  // Two modules that import each other's types only, which Biome's cycle rule does not follow.
  "packages/service/src/zz_selftest_cycle_a.ts":
    'import type { B } from "./zz_selftest_cycle_b.ts";\nexport type A = { b?: B };\n',
  "packages/service/src/zz_selftest_cycle_b.ts":
    'import type { A } from "./zz_selftest_cycle_a.ts";\nexport type B = { a?: A };\n',
};
const [quality, complex] = planted(qualityFixtures, () => [
  run("node", "tools/quality.ts").output,
  lintFails(complexity, "packages/service/src/zz_selftest_complex.ts"),
]);
const qualityMissed = [
  !quality.includes("zz_selftest_clone_a.ts") && "the clone in a",
  !quality.includes("zz_selftest_clone_b.ts") && "the clone in b",
  quality.includes("zz_selftest_clone.test.ts") && "(reported) the clone in a test",
  !quality.includes("zz-selftest-unused.tsx") && "the ui module nothing imports",
  !quality.includes("zz_selftest_suppressed.ts: export function zzSelftestSuppressed") &&
    "the suppression site the baseline does not hold",
  !complex && "the complex function, at error",
  !quality.includes("packages/service/src/zz_selftest_cycle_a.ts") && "the import cycle",
].filter(Boolean);
if (qualityMissed.length)
  failures.push(`pnpm quality or Biome did not report:\n  ${qualityMissed.join("\n  ")}`);

/**
 * `pnpm size:report` refuses a package grown past its allowance, here 150 lines on the OIDC
 * adapter's 146, and prints one grown within it; `pnpm tree:report` refuses a production package
 * swapped for another, the count unchanged.
 */
const lines = (n: number) => Array.from({ length: n }, (_, i) => `export const zz${i} = ${i};`);
const size = planted(
  {
    "packages/adapters/oidc/src/zz_selftest_size.ts": `${lines(150).join("\n")}\n`,
    "packages/ports/src/zz_selftest_size.ts": `${lines(3).join("\n")}\n`,
  },
  () => run("node", "tools/size-report.ts"),
);
if (
  !size.status ||
  !size.output.includes("@ofrecord/adapter-oidc grew 150 lines") ||
  !/within the allowance.*@ofrecord\/ports \+3/.test(size.output)
)
  failures.push(
    `size-report did not refuse the grown package and print the other:\n${size.output}`,
  );
// Growth a commit made after the baseline last changed refuses within the allowance too.
const landed = rewritten(
  "tools/size-baseline.json",
  (text) =>
    text.replace(
      /("@ofrecord\/ports": \{\s*"lines": )(\d+)/,
      (_, key, n) => `${key}${Number(n) - 3}`,
    ),
  () => run("env", "SIZE_BASELINE_AT=0", "node", "tools/size-report.ts"),
);
if (!landed.status || !landed.output.includes("@ofrecord/ports grew 3 lines in a commit after"))
  failures.push(`size-report did not refuse committed growth with no reason:\n${landed.output}`);
const baselineTree = "tools/tree-baseline.json";
const swappedOut = (
  JSON.parse(readFileSync(baselineTree, "utf8")) as { apps: Record<string, string[]> }
).apps["@ofrecord/api"]?.[0];
const tree = rewritten(
  baselineTree,
  (text) => text.replace(`"${swappedOut}"`, '"zz-selftest-swapped@1.0.0"'),
  () => run("node", "tools/tree-report.ts"),
);
if (
  !tree.status ||
  !tree.output.includes(`+ ${swappedOut}`) ||
  !tree.output.includes("- zz-selftest-swapped@1.0.0")
)
  failures.push(`tree-report passed a swapped package:\n${tree.output}`);
if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}

console.log(
  `lint-selftest: ${Object.keys(restricted).length} restricted imports and ${Object.keys(extensionless).length} extensionless imports refused; banned-words refused ${expected.size} fixture lines and passed ${Object.values(bannedLines).reduce((n, f) => n + f.lines.length, 0) - expected.size}; test-support-imports refused ${Object.keys(testSupport).length} imports of test support; adapter-contracts refused an unannotated factory and an untested typed one; check-client refused a planted build and passed a clean one; knip, jscpd, the ui check, the suppression baseline, the complexity limit, size-report, and tree-report each fired`,
);
