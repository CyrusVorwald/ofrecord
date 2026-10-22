/**
 * Installed production packages per app, by name, compared with the sorted lists in
 * tools/tree-baseline.json, so one package swapped for another fails as surely as one added. Any
 * change fails the check until the baseline is updated deliberately
 * (`node tools/tree-report.ts --update "<reason>"`, the reason recorded with the date) with a
 * DECISIONS.md line for the import. Versions are pnpm-lock.yaml's, and `pnpm audit` reads them, so
 * a patch release changes neither the lists nor this check. Counts are of installed packages, which
 * for the web app include the TanStack Start build plugin's tree; the served bundle is smaller.
 */
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

/** One package in `pnpm ls --json`: what it depends on, recursively. */
interface DependencyNode {
  dependencies?: Record<string, DependencyNode>;
}

/** The packages added to and removed from each app's list. */
export function changes(
  before: Record<string, string[]>,
  now: Record<string, string[]>,
): Record<string, { added: string[]; removed: string[] }> {
  return Object.fromEntries(
    Object.entries(now).map(([app, packages]) => {
      const was = before[app] ?? [];
      return [
        app,
        {
          added: packages.filter((p) => !was.includes(p)),
          removed: was.filter((p) => !packages.includes(p)),
        },
      ];
    }),
  );
}

/** Every package an app installs for production, by name, its own workspace packages aside. */
function installed(app: string): string[] {
  const raw = execSync(`pnpm --filter ${app} ls --prod --depth Infinity --json`, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const seen = new Set<string>();
  const walk = (deps: DependencyNode["dependencies"]) => {
    for (const [name, info] of Object.entries(deps ?? {})) {
      if (!name.startsWith("@ofrecord/")) seen.add(name);
      walk(info.dependencies);
    }
  };
  for (const root of JSON.parse(raw) as DependencyNode[]) walk(root.dependencies);
  return [...seen].sort();
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { update: { type: "string" } }, strict: true });
  const baselinePath = "tools/tree-baseline.json";
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as {
    apps: Record<string, string[]>;
  };
  const trees = Object.fromEntries(
    ["@ofrecord/api", "@ofrecord/web"].map((app) => [app, installed(app)]),
  );
  const found = changes(baseline.apps, trees);
  for (const [app, { added, removed }] of Object.entries(found)) {
    console.log(
      `${app}: ${trees[app]?.length} installed production packages (baseline ${baseline.apps[app]?.length ?? 0})`,
    );
    for (const p of added) console.log(`  + ${p}`);
    for (const p of removed) console.log(`  - ${p}`);
  }
  const changed = Object.values(found).some((c) => c.added.length || c.removed.length);
  if (values.update) {
    const date = new Date().toISOString().slice(0, 10);
    writeFileSync(
      baselinePath,
      `${JSON.stringify({ date, reason: values.update, apps: trees }, null, 2)}\n`,
    );
    console.log(`baseline updated: ${baselinePath}`);
  } else if (changed) {
    console.error(
      'Dependency tree changed. Record the import or removal in DECISIONS.md and run `node tools/tree-report.ts --update "<reason>"`.',
    );
    process.exit(1);
  }
}
