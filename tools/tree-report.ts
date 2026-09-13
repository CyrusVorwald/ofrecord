/** Runtime dependency tree size per app, printed in CI so growth is visible in every run. */
import { execSync } from "node:child_process";

for (const app of ["@ofrecord/api", "@ofrecord/web"]) {
  const raw = execSync(`pnpm --filter ${app} ls --prod --depth Infinity --json`, {
    encoding: "utf8",
  });
  const tree = JSON.parse(raw) as { dependencies?: Record<string, unknown> }[];
  const seen = new Set<string>();
  const walk = (
    deps: Record<string, { version?: string; dependencies?: Record<string, unknown> }> | undefined,
  ) => {
    for (const [name, info] of Object.entries(deps ?? {})) {
      if (name.startsWith("@ofrecord/")) {
        walk(info.dependencies as never);
        continue;
      }
      seen.add(`${name}@${info.version ?? "?"}`);
      walk(info.dependencies as never);
    }
  };
  for (const root of tree) walk(root.dependencies as never);
  console.log(`${app}: ${seen.size} runtime packages`);
}
