/**
 * Duplication and complexity only fall, and no shared ui module sits unused. Three checks:
 *
 * 1. jscpd finds every duplicated block of 50 tokens and 5 lines in the source and fails on one
 *    missing from `tools/jscpd-baseline.json`; a baselined clone that is gone fails too, so the
 *    file holds exactly what exists.
 * 2. Each function over Biome's cognitive complexity limit carries a `biome-ignore` comment, and
 *    their number may not differ from `tools/quality-baseline.json`.
 * 3. Each module in `packages/ui/src/{components,hooks,lib,classes,testing}` is imported from
 *    outside itself (packages/ui/README.md, "Delete a component nothing imports"). knip cannot
 *    check this: every path ui's `exports` wildcards match is an entry to it.
 *
 * `--update` rewrites both baselines to what exists, and refuses to raise either count unless
 * `--accept-growth "<reason>"` gives the reason, which it records with the date.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

const JSCPD_BASELINE = "tools/jscpd-baseline.json";
const BASELINE = "tools/quality-baseline.json";
const SUPPRESSION = /\/\/ biome-ignore lint\/complexity\/noExcessiveCognitiveComplexity:/g;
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
  "apps/api/src",
  "tools",
  ...readdirSync("packages").map((p) => `packages/${p}/src`),
  ...readdirSync("packages/adapters").map((p) => `packages/adapters/${p}/src`),
].filter((root) => sourceFiles.some((f) => f.startsWith(`${root}/`)));
const ignores = [
  // A test states its setup in full, and a story is one written-out state.
  "**/*.test.ts",
  "**/*.test.tsx",
  "**/*.stories.tsx",
  // Test support.
  "**/testing/**",
  "**/fixtures/**",
  "**/e2e/**",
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
const baselined = () =>
  Object.values(
    (JSON.parse(readFileSync(JSCPD_BASELINE, "utf8")) as { fingerprints: Record<string, number> })
      .fingerprints,
  ).reduce((sum, n) => sum + n, 0);
const clones = jscpd(["--fail-on-new-clones", "0"]);
const found = Number(/Found (\d+) clones/.exec(clones.output)?.[1] ?? 0);
const clonesBefore = baselined();

// 2. Complexity suppressions, and those added since the last commit.
const sites = (f: string) => readFileSync(f, "utf8").match(SUPPRESSION)?.length ?? 0;
const suppressions = sourceFiles.filter((f) => sites(f) > 0);
const count = suppressions.reduce((n, f) => n + sites(f), 0);
const untracked = new Set(
  run(() => execFileSync("git", ["ls-files", "-o", "--exclude-standard"], options)).output.split(
    "\n",
  ),
);
const addedLine = new RegExp(`^\\+.*${SUPPRESSION.source}`, "m");
const added = [
  ...run(() => execFileSync("git", ["diff", "-U0", "HEAD", "--", "*.ts", "*.tsx"], options))
    .output.split(/^diff --git a\/\S+ b\//m)
    .filter((patch) => addedLine.test(patch))
    .map((patch) => patch.slice(0, patch.indexOf("\n"))),
  ...suppressions.filter((f) => untracked.has(f)),
];
const baseline = JSON.parse(readFileSync(BASELINE, "utf8")) as { complexitySuppressions: number };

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

if (update) {
  const grew = found > clonesBefore || count > baseline.complexitySuppressions;
  if (grew && !growthReason) {
    console.error(
      `Raising a baseline needs --accept-growth "<reason>" (clones ${clonesBefore} -> ${found}, suppressions ${baseline.complexitySuppressions} -> ${count}).`,
    );
    process.exit(1);
  }
  jscpd(["--update-baseline"]);
  if (grew || found < clonesBefore || count < baseline.complexitySuppressions) {
    const date = new Date().toISOString().slice(0, 10);
    const reason = growthReason ?? "lowered";
    writeFileSync(
      BASELINE,
      `${JSON.stringify({ date, complexitySuppressions: count, reason }, null, 2)}\n`,
    );
  }
  console.log(`quality: baselines updated to ${baselined()} clones and ${count} suppressions`);
} else {
  if (!clones.ok)
    failures.push(`jscpd found clones missing from ${JSCPD_BASELINE}:\n${clones.output}`);
  else if (found < clonesBefore)
    failures.push(
      `A baselined clone is gone (${found} of ${clonesBefore}): run \`pnpm quality --update\`.`,
    );
  if (count > baseline.complexitySuppressions)
    failures.push(
      `${count} complexity suppressions, over the baseline of ${baseline.complexitySuppressions}. Bring the function under Biome's limit of 15. Added since the last commit:\n  ${added.join("\n  ") || "(none)"}`,
    );
  else if (count < baseline.complexitySuppressions)
    failures.push(
      `${count} complexity suppressions, under the baseline of ${baseline.complexitySuppressions}: run \`pnpm quality --update\`.`,
    );
}
if (failures.length) {
  console.error(failures.join("\n\n"));
  process.exit(1);
}
console.log(
  `quality: ${found} clones and ${count} complexity suppressions, as baselined; every ui module is imported`,
);
