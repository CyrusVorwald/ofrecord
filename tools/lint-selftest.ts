/**
 * Proves the import rules in biome.json fire (Biome replaces override options per file, so an
 * overlapping override can silence another). Each fixture must produce its rule's diagnostic: the
 * restricted imports, and a relative import without its `.ts` extension where Node runs the source,
 * which typechecks and passes Vitest under bundler resolution but fails under Node. Since an
 * override restates the groups of the one it overlaps, every override for runtime code must carry
 * the test-helper group whole, which is checked first. Then proves `pnpm banned-words` refuses
 * exactly the fixture lines it should: the word, its plural, and its hyphenated compounds in text
 * and JSX, and an API field that contains it, but not a longer word, a class name, or a path; that
 * `pnpm adapter-imports` refuses a relative import of test support; and that tools/check-client.ts
 * refuses a planted build and passes a clean one.
 */
import { spawnSync } from "node:child_process";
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
      const { status, output } = run("pnpm", "exec", "biome", "lint", `--only=${rule}`, file);
      if (!status || !output.includes(rule.split("/")[1] as string))
        failures.push(`${file} (${rule})`);
    }
  }
} finally {
  for (const file of Object.keys(fixtures)) rmSync(file, { force: true });
}
if (failures.length) {
  console.error(`Import rules did not fire for:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}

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
const refused = new Set<string>();
try {
  for (const [file, { head, lines, tail }] of Object.entries(bannedLines)) {
    writeFileSync(file, [head, ...lines.map(([line]) => line), tail, ""].join("\n"));
    lines.forEach(([, bad], i) => {
      if (bad) expected.add(`${file}:${i + 2}`);
    });
  }
  const { output } = run("node", "tools/banned-words.ts");
  for (const m of output.matchAll(/^(\S*zz_selftest_banned\.tsx?:\d+):/gm))
    refused.add(m[1] as string);
} finally {
  for (const file of Object.keys(bannedLines)) rmSync(file, { force: true });
}
const missed = [...expected].filter((l) => !refused.has(l));
const extra = [...refused].filter((l) => !expected.has(l));
if (missed.length || extra.length) {
  console.error(
    `banned-words did not refuse:\n  ${missed.join("\n  ") || "(none)"}\nand refused:\n  ${extra.join("\n  ") || "(none)"}`,
  );
  process.exit(1);
}
/** Relative imports of test support: `from` a bare directory, for a side effect, and dynamic. */
const testSupport: Record<string, string> = {
  "packages/service/src/zz_selftest_testsupport_from.ts": 'export * from "./testing";\n',
  "packages/service/src/zz_selftest_testsupport_side.ts": 'import "./testing/harness.ts";\n',
  "packages/service/src/zz_selftest_testsupport_dynamic.ts":
    'export const h = () => import("./testing/harness.ts");\n',
};
try {
  for (const [file, text] of Object.entries(testSupport)) writeFileSync(file, text);
  const { status, output } = run("node", "tools/adapter-imports.ts");
  const unseen = Object.keys(testSupport).filter((f) => !output.includes(f));
  if (!status || unseen.length) failures.push(`adapter-imports passed ${unseen.join(", ")}`);
} finally {
  for (const file of Object.keys(testSupport)) rmSync(file, { force: true });
}

/** A build with zod, contract text, two outside origins, and no cmdk licence; and a clean one. */
const client = "tools/zz_selftest_client";
const description =
  /description:\s*"([^"]{20,})"/.exec(
    readFileSync("packages/schemas/src/contracts/cases.ts", "utf8"),
  )?.[1] ?? "";
const planted = [
  "zz.js ships zod.",
  `zz.js ships contract text: "${description}"`,
  "zz.js names https://evil.example.",
  "zz.js names //evil.example.com.",
  "No built file carries cmdk's licence, which command-score.ts ports.",
];
try {
  mkdirSync(`${client}/planted`, { recursive: true });
  mkdirSync(`${client}/clean`, { recursive: true });
  writeFileSync(
    `${client}/planted/zz.js`,
    `ZodError;"${description}";"https://evil.example";"//evil.example.com";`,
  );
  writeFileSync(
    `${client}/clean/zz.js`,
    '/* Copyright (c) 2022 Paco Coursey. The above copyright notice and this permission notice shall be included */"https://react.dev";',
  );
  const bad = run("node", "tools/check-client.ts", `${client}/planted`);
  const unseen = planted.filter((line) => !bad.output.includes(line));
  if (bad.status !== 1 || !description || unseen.length)
    failures.push(`check-client passed the planted build: ${unseen.join("; ")}`);
  const good = run("node", "tools/check-client.ts", `${client}/clean`);
  if (good.status !== 0) failures.push(`check-client refused the clean build: ${good.output}`);
} finally {
  rmSync(client, { recursive: true, force: true });
}
if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}

console.log(
  `lint-selftest: ${Object.keys(restricted).length} restricted imports and ${Object.keys(extensionless).length} extensionless imports refused; banned-words refused ${expected.size} fixture lines and passed ${Object.values(bannedLines).reduce((n, f) => n + f.lines.length, 0) - expected.size}; adapter-imports refused ${Object.keys(testSupport).length} imports of test support; check-client refused a planted build and passed a clean one`,
);
