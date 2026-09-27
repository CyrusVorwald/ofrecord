/**
 * A cached test or typecheck result is valid only while its inputs are unchanged, and a package's
 * tests read its workspace dependencies' sources. Each `test` and `typecheck` task depends on its
 * package's `transit` task, and each `transit` on its dependencies' (turbo.json), so an edit in
 * `packages/schemas` changes the hash of every task downstream. This reads Turborepo's dry run and
 * fails when a task hashes only its own package's files, or leaves out a file outside its package
 * that its turbo.json names, such as `docs/glossary.md`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, normalize } from "node:path";

interface DryTask {
  taskId: string;
  package: string;
  task: string;
  directory: string;
  dependencies: string[];
  /** Each hashed file, relative to the package. */
  inputs: Record<string, string>;
}

const dry = JSON.parse(
  execFileSync("pnpm", ["exec", "turbo", "run", "test", "typecheck", "--dry=json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  }),
) as { tasks: DryTask[] };

const byId = new Map(dry.tasks.map((t) => [t.taskId, t]));
const workspaceDeps = (directory: string): string[] => {
  const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as Record<
    string,
    Record<string, string> | undefined
  >;
  return Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })
    .filter(([, version]) => version.startsWith("workspace:"))
    .map(([name]) => name);
};

const failures: string[] = [];
let checked = 0;
for (const t of dry.tasks) {
  if (t.task !== "test" && t.task !== "typecheck") continue;
  checked += 1;
  const transit = `${t.package}#transit`;
  if (!t.dependencies.includes(transit)) {
    failures.push(`${t.taskId} does not depend on ${transit}`);
    continue;
  }
  const node = byId.get(transit);
  const expected = workspaceDeps(t.directory).map((d) => `${d}#transit`);
  const missing = expected.filter((d) => !node?.dependencies.includes(d));
  if (missing.length) failures.push(`${transit} does not depend on ${missing.join(", ")}`);
}
/** The files outside its package a task names, as repository paths or directory prefixes. */
const ROOT = "$TURBO_ROOT$/";
const outsideInputs = (t: DryTask): string[] => {
  const config = JSON.parse(readFileSync(join(t.directory, "turbo.json"), "utf8")) as {
    tasks?: Record<string, { inputs?: string[] }>;
  };
  return (config.tasks?.[t.task]?.inputs ?? [])
    .filter((i) => i.startsWith(ROOT))
    .map((i) => i.slice(ROOT.length).replace(/\*\*.*$/, ""));
};
for (const t of dry.tasks) {
  const hashed = Object.keys(t.inputs).map((k) => normalize(join(t.directory, k)));
  for (const path of outsideInputs(t)) {
    if (!hashed.some((h) => h.startsWith(path))) failures.push(`${t.taskId} does not hash ${path}`);
  }
}
if (!byId.get("@ofrecord/glossary#transit")?.inputs["../../docs/glossary.md"]) {
  failures.push("@ofrecord/glossary#transit does not hash docs/glossary.md");
}
for (const required of ["@ofrecord/api#test", "@ofrecord/service#test"]) {
  if (!byId.get(required)?.dependencies.length) failures.push(`${required} lists no dependency`);
}
if (failures.length) {
  console.error(`A cached result could outlive a change upstream:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log(`turbo-graph: ${checked} test and typecheck tasks hash their workspace dependencies`);
