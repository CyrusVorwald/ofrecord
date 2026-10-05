/**
 * Installed production dependency count per app, compared with tools/tree-baseline.json. Any change fails
 * the check until the baseline is updated deliberately (`node tools/tree-report.ts --update`) with a
 * DECISIONS.md line for the import. Counts are of installed packages, which for the web app include the
 * TanStack Start build plugin's tree; the served bundle is smaller.
 */
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

/** One package in `pnpm ls --json`: its version and what it depends on, recursively. */
interface DependencyNode {
  version?: string;
  dependencies?: Record<string, DependencyNode>;
}

const baselinePath = "tools/tree-baseline.json";
const update = process.argv.includes("--update");
const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as Record<string, number>;
const counts: Record<string, number> = {};

for (const app of ["@ofrecord/api", "@ofrecord/web"]) {
  const raw = execSync(`pnpm --filter ${app} ls --prod --depth Infinity --json`, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const tree = JSON.parse(raw) as DependencyNode[];
  const seen = new Set<string>();
  const walk = (deps: DependencyNode["dependencies"]) => {
    for (const [name, info] of Object.entries(deps ?? {})) {
      if (!name.startsWith("@ofrecord/")) seen.add(`${name}@${info.version ?? "?"}`);
      walk(info.dependencies);
    }
  };
  for (const root of tree) walk(root.dependencies);
  counts[app] = seen.size;
}

let changed = false;
for (const [app, count] of Object.entries(counts)) {
  const before = baseline[app];
  const delta =
    before === undefined
      ? ""
      : ` (baseline ${before}, ${count - before >= 0 ? "+" : ""}${count - before})`;
  console.log(`${app}: ${count} installed production packages${delta}`);
  if (before !== undefined && count !== before) changed = true;
}

if (update) {
  writeFileSync(baselinePath, `${JSON.stringify(counts, null, 2)}\n`);
  console.log(`baseline updated: ${baselinePath}`);
} else if (changed) {
  console.error(
    "Dependency tree changed. Record the import or removal in DECISIONS.md and run `node tools/tree-report.ts --update`.",
  );
  process.exit(1);
}
