/**
 * Installed production packages per app, by name and version, compared with the sorted lists in
 * tools/tree-baseline.json, so one package swapped for another fails as surely as one added. Any
 * change fails the check until the baseline is updated deliberately
 * (`node tools/tree-report.ts --update "<reason>"`, the reason recorded with the date) with a
 * DECISIONS.md line for the import. Counts are of installed packages, which for the web app include
 * the TanStack Start build plugin's tree; the served bundle is smaller.
 */
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

/** One package in `pnpm ls --json`: its version and what it depends on, recursively. */
interface DependencyNode {
  version?: string;
  dependencies?: Record<string, DependencyNode>;
}

const baselinePath = "tools/tree-baseline.json";
const updateAt = process.argv.indexOf("--update");
const reason = updateAt === -1 ? undefined : process.argv[updateAt + 1];
if (updateAt !== -1 && !reason) {
  console.error('--update needs the reason: node tools/tree-report.ts --update "<reason>"');
  process.exit(1);
}
const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as {
  apps: Record<string, string[]>;
};
const trees: Record<string, string[]> = {};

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
  trees[app] = [...seen].sort();
}

let changed = false;
for (const [app, packages] of Object.entries(trees)) {
  const before = baseline.apps[app] ?? [];
  const added = packages.filter((p) => !before.includes(p));
  const removed = before.filter((p) => !packages.includes(p));
  console.log(
    `${app}: ${packages.length} installed production packages (baseline ${before.length})`,
  );
  for (const p of added) console.log(`  + ${p}`);
  for (const p of removed) console.log(`  - ${p}`);
  if (added.length || removed.length) changed = true;
}

if (reason) {
  const date = new Date().toISOString().slice(0, 10);
  writeFileSync(baselinePath, `${JSON.stringify({ date, reason, apps: trees }, null, 2)}\n`);
  console.log(`baseline updated: ${baselinePath}`);
} else if (changed) {
  console.error(
    'Dependency tree changed. Record the import or removal in DECISIONS.md and run `node tools/tree-report.ts --update "<reason>"`.',
  );
  process.exit(1);
}
