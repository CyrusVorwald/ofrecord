/**
 * Proves the import rules in biome.json fire (Biome replaces override options per file, so an
 * overlapping override can silence another). Each fixture must produce its rule's diagnostic: the
 * restricted imports, and a relative import without its `.ts` extension where Node runs the source,
 * which typechecks and passes Vitest under bundler resolution but fails under Node. Since an
 * override restates the groups of the one it overlaps, every override for runtime code must carry
 * the test-helper group whole, which is checked first. Then proves `pnpm banned-words` refuses
 * exactly the fixture lines it should: the word, its plural, and its hyphenated compounds in text,
 * and an API field that contains it, but not a longer word, a class name, or a path. Last, proves
 * knip reports an unused file, export, and dependency, `pnpm quality` a clone and an unused ui
 * module, and Biome a function over the complexity limit.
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

/** What a failing command printed; nothing when it passes, so a rule that only warns is caught. */
const run = (command: string, args: string[]): string => {
  try {
    execFileSync(command, args, { encoding: "utf8", stdio: "pipe" });
    return "";
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    return `${e.stdout ?? ""}${e.stderr ?? ""}`;
  }
};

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
      const output = run("pnpm", ["exec", "biome", "lint", `--only=${rule}`, file]);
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
      ["  footstep: 3,", false],
      ["  stepwise: 4,", false],
    ],
    tail: "};",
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
  for (const m of run("node", ["tools/banned-words.ts"]).matchAll(
    /^(\S*zz_selftest_banned\.ts:\d+):/gm,
  ))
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
/** knip reads the engine's Vitest entries: an orphan file, an unused export, an unlisted import. */
const knipFixtures: Record<string, string> = {
  "packages/engine/src/zz_selftest_orphan.ts": "export const orphan = 1;\n",
  "packages/engine/src/zz_selftest_exports.ts":
    "export const used = 1;\nexport const zzSelftestUnused = 2;\n",
  "packages/engine/src/zz_selftest_knip.test.ts":
    'import "zz-selftest-unlisted";\nimport { used } from "./zz_selftest_exports.ts";\n\nexport const read = used;\n',
};
interface KnipIssue {
  file: string;
  files: { name: string }[];
  exports: { name: string }[];
  unlisted: { name: string }[];
  unresolved: { name: string }[];
}
let knip: KnipIssue[] = [];
try {
  for (const [file, text] of Object.entries(knipFixtures)) writeFileSync(file, text);
  knip = (
    JSON.parse(
      execFileSync(
        "pnpm",
        ["exec", "knip", "--workspace", "@ofrecord/engine", "--reporter", "json", "--no-exit-code"],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      ),
    ) as { issues: KnipIssue[] }
  ).issues;
} finally {
  for (const file of Object.keys(knipFixtures)) rmSync(file, { force: true });
}
const knipNames = (kind: "files" | "exports" | "unlisted" | "unresolved") =>
  knip.flatMap((i) => i[kind].map((x) => x.name));
const knipMissed = [
  !knipNames("files").includes("packages/engine/src/zz_selftest_orphan.ts") && "the orphan file",
  !knipNames("exports").includes("zzSelftestUnused") && "the unused export",
  knipNames("exports").includes("used") && "(reported) the used export",
  ![...knipNames("unlisted"), ...knipNames("unresolved")].includes("zz-selftest-unlisted") &&
    "the unlisted import",
].filter(Boolean);
if (knipMissed.length) {
  console.error(`knip did not report:\n  ${knipMissed.join("\n  ")}`);
  process.exit(1);
}

/**
 * `pnpm quality` refuses a clone of 50 tokens in the source but not in a test, a ui module nothing
 * imports; Biome refuses a function over the complexity limit at error.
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
const ifs = Array.from({ length: 8 }, (_, i) => `    if (x > ${i}) { if (x % 2) n++; else n--; }`);
const qualityFixtures: Record<string, string> = {
  "packages/service/src/zz_selftest_clone_a.ts": cloneBody,
  "packages/service/src/zz_selftest_clone_b.ts": cloneBody,
  "packages/service/src/zz_selftest_clone.test.ts": cloneBody,
  "packages/ui/src/components/zz-selftest-unused.tsx": "export const Unused = () => null;\n",
  "packages/service/src/zz_selftest_complex.ts": `export function zzSelftestComplex(xs: number[]): number {\n  let n = 0;\n  for (const x of xs) {\n${ifs.join("\n")}\n  }\n  return n;\n}\n`,
};
let quality = "";
let complexity = "";
try {
  for (const [file, text] of Object.entries(qualityFixtures)) writeFileSync(file, text);
  quality = run("node", ["tools/quality.ts"]);
  complexity = run("pnpm", [
    ...["exec", "biome", "lint", "--only=complexity/noExcessiveCognitiveComplexity"],
    "packages/service/src/zz_selftest_complex.ts",
  ]);
} finally {
  for (const file of Object.keys(qualityFixtures)) rmSync(file, { force: true });
}
const qualityMissed = [
  !quality.includes("zz_selftest_clone_a.ts") && "the clone in a",
  !quality.includes("zz_selftest_clone_b.ts") && "the clone in b",
  quality.includes("zz_selftest_clone.test.ts") && "(reported) the clone in a test",
  !quality.includes("zz-selftest-unused.tsx") && "the ui module nothing imports",
  !complexity.includes("noExcessiveCognitiveComplexity") && "the complex function, at error",
].filter(Boolean);
if (qualityMissed.length) {
  console.error(`pnpm quality or Biome did not report:\n  ${qualityMissed.join("\n  ")}`);
  process.exit(1);
}

console.log(
  `lint-selftest: ${Object.keys(restricted).length} restricted imports and ${Object.keys(extensionless).length} extensionless imports refused; banned-words refused ${expected.size} fixture lines and passed ${Object.values(bannedLines).reduce((n, f) => n + f.lines.length, 0) - expected.size}; knip, jscpd, the ui check, and the complexity limit each fired`,
);
