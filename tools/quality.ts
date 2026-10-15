/**
 * Duplication and complexity only fall, and no shared ui module sits unused. Three checks:
 *
 * 1. jscpd finds every duplicated block of 50 tokens and 5 lines in the source and fails on one
 *    missing from `tools/jscpd-baseline.json`; a baselined clone that is gone fails too, so the
 *    file holds exactly what exists.
 * 2. Each function over Biome's cognitive complexity limit carries a `biome-ignore` comment, and
 *    the sites, each a file and the line the comment suppresses, are exactly those
 *    `tools/quality-baseline.json` lists: one added fails, even beside one removed. Each site's
 *    score, its complexity as Biome counts it with the comment taken away, is recorded beside it,
 *    and one that rose fails: a grandfathered function may only shrink (wave 5 static review S3).
 * 3. Each module in `packages/ui/src/{components,hooks,lib,classes,testing}` is imported from
 *    outside itself (packages/ui/README.md, "Delete a component nothing imports"). knip cannot
 *    check this: every path ui's `exports` wildcards match is an entry to it.
 *
 * 4. Import cycles among each package's own modules, type-only imports included, which Biome's
 *    `noImportCycles` does not follow (wave 5 static review S1): every module in a cycle is listed in
 *    `tools/quality-baseline.json`, and one joining a cycle fails.
 *
 * `--update` rewrites both baselines to what exists, and refuses a clone or a suppression site the
 * baselines do not hold, a swapped one included, unless `--accept-growth "<reason>"` gives the
 * reason, which it records with the date.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

const JSCPD_BASELINE = "tools/jscpd-baseline.json";
const BASELINE = "tools/quality-baseline.json";
const SUPPRESSION =
  /\/\/ biome-ignore lint\/complexity\/noExcessiveCognitiveComplexity:.*\n\s*(.*)/g;
const update = process.argv.includes("--update");
const growthAt = process.argv.indexOf("--accept-growth");
const growthReason = growthAt === -1 ? undefined : process.argv[growthAt + 1];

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
// A file unmerged mid-merge is listed once per stage, so the list is made unique.
const sourceFiles = [
  ...new Set(
    run(() =>
      execFileSync("git", ["ls-files", "-co", "--exclude-standard", "*.ts", "*.tsx"], options),
    ).output.split("\n"),
  ),
].filter((f) => f && existsSync(f));
const failures: string[] = [];

// 1. Duplication.
const roots = [
  "apps/web/src",
  "apps/web/e2e",
  "apps/api/src",
  "tools",
  ...readdirSync("packages").map((p) => `packages/${p}/src`),
  ...readdirSync("packages/adapters").map((p) => `packages/adapters/${p}/src`),
].filter((root) => sourceFiles.some((f) => f.startsWith(`${root}/`)));
const ignores = [
  // A test states its setup in full; a story and a browser test are held to the rest's rule.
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
  return run(() => execFileSync("pnpm", ["exec", "jscpd", ...args], options));
};
const fingerprints = () =>
  (JSON.parse(readFileSync(JSCPD_BASELINE, "utf8")) as { fingerprints: Record<string, number> })
    .fingerprints;
const baselined = () => Object.values(fingerprints()).reduce((sum, n) => sum + n, 0);
const clones = jscpd(["--fail-on-new-clones", "0"]);
const found = Number(/Found (\d+) clones/.exec(clones.output)?.[1] ?? 0);
const clonesBefore = baselined();

// 2. Complexity suppressions, each its file and the line it suppresses.
const sites = sourceFiles
  .flatMap((f) => [...readFileSync(f, "utf8").matchAll(SUPPRESSION)].map((m) => `${f}: ${m[1]}`))
  .sort();
const baseline = JSON.parse(readFileSync(BASELINE, "utf8")) as {
  complexitySuppressions: string[];
  scores?: Record<string, number>;
};

/**
 * Each suppression site's score: every suppressed file copied with its comments blanked (lines
 * kept) into an ignored scratch folder, Biome's own rule run over the copies, and each diagnostic
 * given to the nearest suppression above it.
 */
function scoresOf(files: readonly string[]): Record<string, number> {
  const scratch = ".quality-scores";
  rmSync(scratch, { recursive: true, force: true });
  const comment = /\/\/ biome-ignore lint\/complexity\/noExcessiveCognitiveComplexity:.*/g;
  for (const file of files) {
    mkdirSync(dirname(join(scratch, file)), { recursive: true });
    writeFileSync(join(scratch, file), readFileSync(file, "utf8").replace(comment, "//"));
  }
  const args = ["exec", "biome", "lint", "--vcs-use-ignore-file=false", "--reporter=json"];
  const only = "--only=complexity/noExcessiveCognitiveComplexity";
  const linted = run(() => execFileSync("pnpm", [...args, only, scratch], options)).output;
  rmSync(scratch, { recursive: true, force: true });
  const json = linted.split("\n").find((line) => line.startsWith('{"summary"')) ?? "{}";
  const report = JSON.parse(json) as {
    diagnostics?: { message: string; location: { path: string; start: { line: number } } }[];
  };
  const scores: Record<string, number> = {};
  for (const d of report.diagnostics ?? []) {
    const file = d.location.path.slice(scratch.length + 1);
    const lines = readFileSync(file, "utf8").split("\n");
    let at = d.location.start.line - 1;
    while (
      at >= 0 &&
      !lines[at]?.includes("biome-ignore lint/complexity/noExcessiveCognitiveComplexity")
    )
      at--;
    const site = `${file}: ${lines[at + 1]?.trim() ?? ""}`;
    const score = Number(/complexity of (\d+)/.exec(d.message)?.[1] ?? 0);
    if (at >= 0) scores[site] = Math.max(scores[site] ?? 0, score);
  }
  return scores;
}
const scores = scoresOf([...new Set(sites.map((site) => site.slice(0, site.indexOf(": "))))]);
const grown = sites.filter(
  (site) => (scores[site] ?? 0) > (baseline.scores?.[site] ?? Number.POSITIVE_INFINITY),
);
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
const added = beyond(sites, baseline.complexitySuppressions);
const removed = beyond(baseline.complexitySuppressions, sites);

// 3. ui modules nothing imports.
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
if (unused.length) failures.push(`ui modules nothing imports:\n  ${unused.join("\n  ")}`);

// 4. Import cycles within a package, type-only edges included, as strongly connected modules.
const relative = /(?:import|export)\s+(?:type\s+)?(?:[^"';]*?\sfrom\s+)?["'](\.{1,2}\/[^"']+)["']/g;
const graph = new Map<string, string[]>();
for (const file of sourceFiles.filter(
  (f) => !/\.test\.tsx?$|\/testing\/|\.stories\.tsx$/.test(f),
)) {
  const edges: string[] = [];
  for (const [, spec = ""] of readFileSync(file, "utf8").matchAll(relative)) {
    const target = normalize(join(dirname(file), spec));
    const found = [target, `${target}.ts`, `${target}.tsx`, join(target, "index.ts")].find((t) =>
      sourceFiles.includes(t),
    );
    if (found) edges.push(found);
  }
  graph.set(file, edges);
}
/** The modules in a cycle: every member of a strongly connected set of more than one (Tarjan). */
function cycled(): string[] {
  let next = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const on = new Set<string>();
  const out: string[] = [];
  const visit = (v: string): void => {
    index.set(v, next);
    low.set(v, next++);
    stack.push(v);
    on.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v) as number, low.get(w) as number));
      } else if (on.has(w)) low.set(v, Math.min(low.get(v) as number, index.get(w) as number));
    }
    if (low.get(v) !== index.get(v)) return;
    const component: string[] = [];
    let w: string | undefined;
    do {
      w = stack.pop() as string;
      on.delete(w);
      component.push(w);
    } while (w !== v);
    if (component.length > 1) out.push(...component);
  };
  for (const v of graph.keys()) if (!index.has(v)) visit(v);
  return out.sort();
}
const inCycles = cycled();
const cyclesBaseline = (baseline as { importCycles?: string[] }).importCycles ?? [];
const joined = inCycles.filter((f) => !cyclesBaseline.includes(f));
const left = cyclesBaseline.filter((f) => !inCycles.includes(f));

if (update) {
  const before = readFileSync(JSCPD_BASELINE, "utf8");
  const known = Object.keys(fingerprints());
  jscpd(["--update-baseline"]);
  const newClones = Object.keys(fingerprints()).filter((f) => !known.includes(f));
  if ((newClones.length || added.length || grown.length || joined.length) && !growthReason) {
    writeFileSync(JSCPD_BASELINE, before);
    console.error(
      `A clone or suppression site the baselines do not hold, or a suppressed function that grew, needs --accept-growth "<reason>":\n  ${[...newClones.map((f) => `clone ${f}`), ...added, ...grown, ...joined.map((f) => `cycle ${f}`)].join("\n  ")}`,
    );
    process.exit(1);
  }
  const rescored = sites.some((site) => scores[site] !== baseline.scores?.[site]);
  if (
    newClones.length ||
    added.length ||
    removed.length ||
    rescored ||
    joined.length ||
    left.length ||
    found !== clonesBefore
  ) {
    const date = new Date().toISOString().slice(0, 10);
    const reason = growthReason ?? "lowered";
    writeFileSync(
      BASELINE,
      `${JSON.stringify({ date, reason, complexitySuppressions: sites, scores, importCycles: inCycles }, null, 2)}\n`,
    );
  }
  console.log(
    `quality: baselines updated to ${baselined()} clones and ${sites.length} suppressions`,
  );
} else {
  if (!clones.ok)
    failures.push(`jscpd found clones missing from ${JSCPD_BASELINE}:\n${clones.output}`);
  else if (found < clonesBefore)
    failures.push(
      `A baselined clone is gone (${found} of ${clonesBefore}): run \`pnpm quality --update\`.`,
    );
  if (added.length)
    failures.push(
      `Complexity suppressions ${BASELINE} does not hold; bring each function under Biome's limit of 15:\n  ${added.join("\n  ")}`,
    );
  else if (grown.length)
    failures.push(
      `Suppressed functions grew past their baselined score; bring them back down:\n  ${grown.map((site) => `${site} (${baseline.scores?.[site]} to ${scores[site]})`).join("\n  ")}`,
    );
  else if (removed.length)
    failures.push(
      `Baselined complexity suppressions are gone: run \`pnpm quality --update\`.\n  ${removed.join("\n  ")}`,
    );
  if (joined.length)
    failures.push(
      `Modules joined an import cycle; break it (inject the dependency, or move the shared types to a leaf module):\n  ${joined.join("\n  ")}`,
    );
  else if (left.length)
    failures.push(
      `Modules left an import cycle: run \`pnpm quality --update\`.\n  ${left.join("\n  ")}`,
    );
}
if (failures.length) {
  console.error(failures.join("\n\n"));
  process.exit(1);
}
console.log(
  `quality: ${found} clones, ${sites.length} complexity suppressions, and ${inCycles.length} modules in import cycles, as baselined; every ui module is imported`,
);
