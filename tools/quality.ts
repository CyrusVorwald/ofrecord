/**
 * Duplication, complexity and import cycles only fall, no shared ui module sits unused, and the
 * service's kernel imports no feature. Six checks, each a
 * function that returns its failures:
 *
 * 1. Clones: jscpd finds every duplicated block of 50 tokens and 5 lines in the source and fails
 *    on one missing from `tools/jscpd-baseline.json`; a baselined clone that is gone fails too, so
 *    the file holds exactly what exists.
 * 2. Suppressions: every function over Biome's cognitive complexity limit that a `biome-ignore`
 *    comment hides, in any of its forms (a line or a block comment; `-all`, `-start` and `-end`;
 *    naming the rule, its group, or `lint`), is a site, a file and the line the function starts
 *    on, and the sites are exactly those `tools/quality-baseline.json` lists: one added fails, even
 *    beside one removed. Biome finds them itself: each file holding such a comment is copied with
 *    the comments blanked into a temporary repository with the configuration (tools/lib/biome.ts),
 *    and each diagnostic there is a site, with its complexity as its score. A score that rose
 *    fails: a grandfathered function may only shrink (wave 5 static review S3). A banned word a
 *    `lint/plugin` comment hides is a site the same way, under `pluginSuppressions`.
 * 3. Overrides: a biome.json override that turns the complexity rule off is listed in the
 *    baseline's `complexityOff` with its reason.
 * 4. Cycles: the modules biome.json still lets import each other's types in a cycle, listed in one
 *    override with `ignoreTypes: true` until each cycle is broken, are each still in one. Biome is
 *    run over them without that override, and a listed module it no longer reports fails, so the
 *    list only shrinks.
 * 5. ui modules: each module in `packages/ui/src/{components,hooks,lib,classes,testing}` is
 *    imported from outside itself (packages/ui/README.md, "Delete a component nothing imports").
 *    knip cannot check this: every path ui's `exports` wildcards match is an entry to it.
 * 6. The service's kernel (tools/lib/service-kernel.ts): each listed module exists and imports, by
 *    value or by type, only listed modules. Biome's `noRestrictedImports` matches an import's text,
 *    not the module it resolves to, so it cannot state this for relative imports.
 *
 * `--update` rewrites both baselines to what exists, and refuses a clone or a suppression site the
 * baselines do not hold, a swapped one included, or a score that rose, unless
 * `--accept-growth "<reason>"` gives the reason, which it records with the date.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { lintCopies } from "./lib/biome.ts";
import { trackedFiles } from "./lib/files.ts";
import { serviceKernel } from "./lib/service-kernel.ts";

const JSCPD_BASELINE = "tools/jscpd-baseline.json";
const BASELINE = "tools/quality-baseline.json";
const RULE = "lint/complexity/noExcessiveCognitiveComplexity";
const JSCPD = fileURLToPath(import.meta.resolve("jscpd/run-jscpd.js"));

interface Baseline {
  date: string;
  reason: string;
  complexitySuppressions: string[];
  scores: Record<string, number>;
  pluginSuppressions: string[];
  /** Each file a biome.json override takes out of the complexity rule, and why. */
  complexityOff: Record<string, string>;
}

const { values: flags } = parseArgs({
  options: { update: { type: "boolean" }, "accept-growth": { type: "string" } },
  strict: true,
});

const options = { encoding: "utf8", stdio: "pipe", maxBuffer: 64 * 1024 * 1024 } as const;
/** A command's output, and whether it passed. */
const run = (command: () => string) => {
  try {
    return { ok: true, output: command() };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    return { ok: false, output: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
};
const sourceFiles = trackedFiles("*.ts", "*.tsx");
const baseline = JSON.parse(readFileSync(BASELINE, "utf8")) as Baseline;

// 1. Clones.
const roots = [
  "apps/web/src",
  "apps/web/e2e",
  "apps/api/src",
  "tools",
  ...readdirSync("packages").map((p) => `packages/${p}/src`),
  ...readdirSync("packages/adapters").map((p) => `packages/adapters/${p}/src`),
].filter((root) => sourceFiles.some((f) => f.startsWith(`${root}/`)));
const ignores = [
  // A test's setup repeated in three files moves to src/testing/ by review (CLAUDE.md, Tests), not
  // by this scan, which would also count a test's assertions; a story and a browser test are held
  // to the rest's rule.
  "**/*.test.ts",
  "**/*.test.tsx",
  // Test support.
  "**/testing/**",
  "**/fixtures/**",
  // Generated.
  "**/*.gen.*",
  "**/routeTree.gen.ts",
  // shadcn's code as shipped.
  "packages/ui/src/components/**",
  // The bundle restates the public row shapes so the format is self-contained; the service's
  // drift test holds the two equal (the file's header comment).
  "packages/schemas/src/audit-package.ts",
];
const jscpd = (extra: string[]) => {
  const args = [
    ...["--format", "typescript,tsx", "--min-tokens", "50", "--min-lines", "5", "--mode", "mild"],
    ...["--ignore", ignores.join(","), "--baseline", JSCPD_BASELINE, "--reporters", "console"],
    ...["--no-tips", "--no-colors", ...extra, ...roots],
  ];
  return run(() => execFileSync(process.execPath, [JSCPD, ...args], options));
};
const fingerprints = () =>
  (JSON.parse(readFileSync(JSCPD_BASELINE, "utf8")) as { fingerprints: Record<string, number> })
    .fingerprints;
const baselined = () => Object.values(fingerprints()).reduce((sum, n) => sum + n, 0);
const clones = jscpd(["--fail-on-new-clones", "0"]);
const found = Number(/Found (\d+) clones/.exec(clones.output)?.[1] ?? 0);
const clonesBefore = baselined();

function cloneFailures(): string[] {
  if (!clones.ok) return [`jscpd found clones missing from ${JSCPD_BASELINE}:\n${clones.output}`];
  if (found < clonesBefore)
    return [
      `A baselined clone is gone (${found} of ${clonesBefore}): run \`pnpm quality --update\`.`,
    ];
  return [];
}

// 2. Suppressions, as Biome finds them with every comment that could hide one taken away.
/** A suppression comment, line or block, and the categories it names. */
const SUPPRESSION =
  /\/\/[ \t]*biome-ignore(?:-all|-start|-end)?[ \t]+([^:\n]*)[^\n]*|\/\*[ \t]*biome-ignore(?:-all|-start|-end)?[ \t]+([^:*]*)[\s\S]*?\*\//g;
const hides = (categories: string) =>
  categories
    .split(/\s+/)
    .some((c) => ["lint", "lint/complexity", RULE, "lint/plugin"].includes(c.replace(/\(.*$/, "")));
/** `text` with each comment that could hide a site blanked, its lines kept. */
const blanked = (text: string) =>
  text.replace(SUPPRESSION, (comment, line?: string, block?: string) =>
    hides(line ?? block ?? "")
      ? comment.startsWith("//")
        ? "//"
        : `/*${comment.replace(/[^\n]/g, "")}*/`
      : comment,
  );
const copies: Record<string, string> = {};
for (const file of sourceFiles) {
  const text = readFileSync(file, "utf8");
  if (!text.includes("biome-ignore")) continue;
  const open = blanked(text);
  if (open !== text) copies[file] = open;
}
const { diagnostics } = Object.keys(copies).length ? lintCopies(copies) : { diagnostics: [] };
/** A site: the file, and the line its diagnostic starts on. */
const siteOf = (path: string, line: number) =>
  `${path}: ${(copies[path] ?? "").split("\n")[line - 1]?.trim() ?? ""}`;
const scores: Record<string, number> = {};
for (const d of diagnostics.filter((d) => d.category === RULE)) {
  const site = siteOf(d.path, d.line);
  const score = Number(/complexity of (\d+)/.exec(d.message)?.[1]);
  if (!Number.isInteger(score)) throw new Error(`Biome's message gave no score: ${d.message}`);
  scores[site] = Math.max(scores[site] ?? 0, score);
}
const sites = Object.keys(scores).sort();
const plugins = [
  ...new Set(diagnostics.filter((d) => d.category === "plugin").map((d) => siteOf(d.path, d.line))),
].sort();

/** The members of `a` beyond those of `b`, counting repeats. */
const beyond = (a: string[], b: string[]) => {
  const left = [...b];
  return a.filter((x) => {
    const i = left.indexOf(x);
    if (i === -1) return true;
    left.splice(i, 1);
    return false;
  });
};
const added = [
  ...beyond(sites, baseline.complexitySuppressions),
  ...beyond(plugins, baseline.pluginSuppressions),
];
const removed = [
  ...beyond(baseline.complexitySuppressions, sites),
  ...beyond(baseline.pluginSuppressions, plugins),
];
const grown = sites.filter((site) => (scores[site] ?? 0) > (baseline.scores[site] ?? 0));

function suppressionFailures(): string[] {
  if (added.length)
    return [
      `Suppressions ${BASELINE} does not hold; bring each function under Biome's limit of 15, or remove the banned word:\n  ${added.join("\n  ")}`,
    ];
  if (grown.length)
    return [
      `Suppressed functions grew past their baselined score; bring them back down:\n  ${grown.map((site) => `${site} (${baseline.scores[site] ?? "no score"} to ${scores[site]})`).join("\n  ")}`,
    ];
  if (removed.length)
    return [
      `Baselined suppressions are gone: run \`pnpm quality --update\`.\n  ${removed.join("\n  ")}`,
    ];
  return [];
}

/** An override as the cycle check reads it. */
interface CycleOverride {
  includes: string[];
  linter?: {
    rules?: { suspicious?: { noImportCycles?: { options?: { ignoreTypes?: boolean } } } };
  };
}

// 3. Overrides that turn the complexity rule off.
interface Override {
  includes: string[];
  linter?: {
    rules?: { complexity?: "off" | Record<string, string | { level?: string }> };
  };
}
const offIn = (o: Override) => {
  const group = o.linter?.rules?.complexity;
  if (group === "off") return true;
  const rule = group?.noExcessiveCognitiveComplexity;
  return rule === "off" || (typeof rule === "object" && rule.level === "off");
};
function overrideFailures(): string[] {
  const { overrides = [] } = JSON.parse(readFileSync("biome.json", "utf8")) as {
    overrides?: Override[];
  };
  const off = overrides.filter(offIn).flatMap((o) => o.includes);
  const listed = Object.keys(baseline.complexityOff);
  const unlisted = off.filter((f) => !listed.includes(f));
  const stale = listed.filter((f) => !off.includes(f));
  return [
    ...(unlisted.length
      ? [
          `biome.json turns the complexity rule off for paths ${BASELINE} does not list with a reason (complexityOff):\n  ${unlisted.join("\n  ")}`,
        ]
      : []),
    ...(stale.length
      ? [`${BASELINE} lists complexityOff paths no override names:\n  ${stale.join("\n  ")}`]
      : []),
  ];
}

// 4. Modules the cycle override still lists.
function cycleFailures(): string[] {
  const config = JSON.parse(readFileSync("biome.json", "utf8")) as { overrides: CycleOverride[] };
  const allowance = config.overrides.find(
    (o) => o.linter?.rules?.suspicious?.noImportCycles?.options?.ignoreTypes === true,
  );
  if (!allowance) return [];
  const strict = { ...config, overrides: config.overrides.filter((o) => o !== allowance) };
  // Only the listed modules are asked about; the rest are there for their imports.
  // The listed modules and every module they reach by a relative import, so each cycle is whole.
  const files: Record<string, string> = {};
  const reach = (file: string): void => {
    if (file in files || !existsSync(file)) return;
    files[file] = readFileSync(file, "utf8");
    for (const [, spec = ""] of files[file].matchAll(/["'](\.{1,2}\/[^"']+)["']/g)) {
      const target = normalize(join(dirname(file), spec));
      const found = [target, `${target}.ts`, `${target}.tsx`, join(target, "index.ts")].find(
        (t) => /\.tsx?$/.test(t) && existsSync(t),
      );
      if (found) reach(found);
    }
  };
  for (const f of allowance.includes) reach(f);
  const { diagnostics } = lintCopies(
    files,
    ["--only=suspicious/noImportCycles"],
    JSON.stringify(strict),
  );
  const cycled = new Set(diagnostics.map((d) => d.path));
  const left = allowance.includes.filter((f) => !cycled.has(f));
  return left.length
    ? [
        `Modules biome.json lets import types in a cycle are in none now; take them out of that override:\n  ${left.join("\n  ")}`,
      ]
    : [];
}

// 5. ui modules nothing imports.
function uiFailures(): string[] {
  const specifiers = /(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g;
  const named = new Set<string>();
  for (const file of sourceFiles) {
    for (const [, spec = ""] of readFileSync(file, "utf8").matchAll(specifiers)) {
      const path = spec.startsWith("@ofrecord/ui/")
        ? `packages/ui/src/${spec.slice("@ofrecord/ui/".length)}`
        : spec.startsWith(".") && file.startsWith("packages/ui/")
          ? normalize(join(dirname(file), spec))
          : undefined;
      if (path) named.add(`${path.replace(/\.tsx?$/, "")}\0${file}`);
    }
  }
  const unused = sourceFiles.filter((f) => {
    if (!/^packages\/ui\/src\/(components|hooks|lib|classes|testing)\/[^/]+\.tsx?$/.test(f))
      return false;
    if (/\.test\.tsx?$/.test(f)) return false;
    const module = f.replace(/\.tsx?$/, "");
    return ![...named].some((n) => n.startsWith(`${module}\0`) && !n.endsWith(`\0${f}`));
  });
  return unused.length ? [`ui modules nothing imports:\n  ${unused.join("\n  ")}`] : [];
}

// 6. The service's kernel imports no feature.
function kernelFailures(): string[] {
  const kernel = new Set(serviceKernel);
  const missing = serviceKernel.filter((f) => !existsSync(f));
  // Every form that names a module: `from`, a side-effect import, `import()` and `import("…").T`.
  const imports = /(?:from\s+|import\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g;
  const crossing = serviceKernel
    .filter((f) => existsSync(f))
    .flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(imports)]
        .map(([, spec = ""]) => normalize(join(dirname(file), spec)))
        .filter((target) => !kernel.has(target))
        .map((target) => `${file} imports ${target}`),
    );
  return [
    ...(missing.length
      ? [`tools/lib/service-kernel.ts lists modules that do not exist:\n  ${missing.join("\n  ")}`]
      : []),
    ...(crossing.length
      ? [
          `The service's kernel imports a module outside it (tools/lib/service-kernel.ts); hand it in through createService instead:\n  ${crossing.join("\n  ")}`,
        ]
      : []),
  ];
}

if (flags.update) {
  const reason = flags["accept-growth"];
  const before = readFileSync(JSCPD_BASELINE, "utf8");
  const known = Object.keys(fingerprints());
  jscpd(["--update-baseline"]);
  const newClones = Object.keys(fingerprints()).filter((f) => !known.includes(f));
  if ((newClones.length || added.length || grown.length) && !reason) {
    writeFileSync(JSCPD_BASELINE, before);
    console.error(
      `A clone or suppression site the baselines do not hold, or a suppressed function that grew, needs --accept-growth "<reason>":\n  ${[...newClones.map((f) => `clone ${f}`), ...added, ...grown].join("\n  ")}`,
    );
    process.exit(1);
  }
  const rescored = sites.some((site) => scores[site] !== baseline.scores[site]);
  if (newClones.length || added.length || removed.length || rescored || found !== clonesBefore) {
    const next: Baseline = {
      ...baseline,
      date: new Date().toISOString().slice(0, 10),
      reason: reason ?? "lowered",
      complexitySuppressions: sites,
      scores,
      pluginSuppressions: plugins,
    };
    writeFileSync(BASELINE, `${JSON.stringify(next, null, 2)}\n`);
  }
  console.log(
    `quality: baselines updated to ${baselined()} clones and ${sites.length + plugins.length} suppressions`,
  );
} else {
  const failures = [
    ...cloneFailures(),
    ...suppressionFailures(),
    ...overrideFailures(),
    ...cycleFailures(),
    ...uiFailures(),
    ...kernelFailures(),
  ];
  if (failures.length) {
    console.error(failures.join("\n\n"));
    process.exit(1);
  }
  console.log(
    `quality: ${found} clones and ${sites.length + plugins.length} suppressions, as baselined; every ui module is imported`,
  );
}
