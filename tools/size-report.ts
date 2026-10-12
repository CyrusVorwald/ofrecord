/**
 * Our own code, counted per workspace package and for `tools`, against `tools/size-baseline.json`.
 * A code line is a line that holds a token: comments and blank lines are not counted, so
 * documentation is never charged. Tests, stories, test support, generated files, migrations,
 * snapshots, and test configuration are left out. A package fails when it grows past its baseline
 * by more than `growthPercent` or `growthFloor` lines, whichever is larger, and a package missing
 * from the baseline fails; growth within the allowance is printed, so none passes unseen. The
 * allowance is a build's own: growth a commit made after the baseline last changed, with nothing
 * uncommitted in the package beside it, has landed with no reason and fails too.
 * `node tools/size-report.ts --update <package> "<reason>"` records that one package's count with
 * the reason and the date.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";

interface Baseline {
  date: string;
  growthPercent: number;
  growthFloor: number;
  packages: Record<string, { lines: number; reason: string }>;
}
const BASELINE = "tools/size-baseline.json";
const updateAt = process.argv.indexOf("--update");
const [updated, reason] = updateAt === -1 ? [] : process.argv.slice(updateAt + 1);
if (updateAt !== -1 && !reason) {
  console.error('--update needs the package and the reason: --update <package> "<reason>"');
  process.exit(1);
}

const excluded =
  /\.test\.tsx?$|\.stories\.tsx$|\/(testing|fixtures|e2e|migrations|__notices__|__snapshots__|\.storybook)\/|\.gen\.|(vitest|playwright)\.config\.ts$/;

/** Each line a token of a TypeScript file stands on, JSDoc aside. */
function tsLines(file: string, text: string): number {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const lines = new Set<number>();
  const visit = (node: ts.Node): void => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode)
      return;
    const children = node.getChildren(source);
    if (children.length) {
      children.forEach(visit);
      return;
    }
    if (node.kind === ts.SyntaxKind.EndOfFileToken || !node.getText(source).trim()) return;
    const first = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
    const last = source.getLineAndCharacterOfPosition(node.getEnd()).line;
    for (let line = first; line <= last; line++) lines.add(line);
  };
  visit(source);
  return lines.size;
}

/** Each non-blank CSS line outside a comment. */
const cssLines = (text: string): number =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ""))
    .split("\n")
    .filter((line) => line.trim()).length;

const owners: [string, string][] = [["tools/", "tools"]];
for (const parent of ["apps", "packages", "packages/adapters"]) {
  for (const dir of readdirSync(parent)) {
    const manifest = `${parent}/${dir}/package.json`;
    if (existsSync(manifest))
      owners.push([
        `${parent}/${dir}/`,
        (JSON.parse(readFileSync(manifest, "utf8")) as { name: string }).name,
      ]);
  }
}
owners.sort((a, b) => b[0].length - a[0].length);

const counts: Record<string, number> = {};
const tracked = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], {
  encoding: "utf8",
});
// A file unmerged mid-merge is listed once per stage.
for (const file of new Set(tracked.split("\n"))) {
  if (!/\.(tsx?|css)$/.test(file) || excluded.test(file) || !existsSync(file)) continue;
  const owner = owners.find(([dir]) => file.startsWith(dir))?.[1];
  if (!owner) continue;
  const text = readFileSync(file, "utf8");
  counts[owner] =
    (counts[owner] ?? 0) + (file.endsWith(".css") ? cssLines(text) : tsLines(file, text));
}

const baseline = JSON.parse(readFileSync(BASELINE, "utf8")) as Baseline;
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
const committedAt = (path: string) => Number(git("log", "-1", "--format=%ct", "--", path) || 0);
// The selftest names the instant, since it cannot commit.
const baselineAt = Number(process.env.SIZE_BASELINE_AT ?? committedAt(BASELINE));
/** Whether the package's growth is all committed, after the baseline last changed. */
const landed = (name: string) => {
  const dir = owners.find(([, owner]) => owner === name)?.[0] ?? "";
  return !git("status", "--porcelain", "--", dir) && committedAt(dir) > baselineAt;
};
const failures: string[] = [];
const grown: string[] = [];
for (const [name, lines] of Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))) {
  const before = baseline.packages[name]?.lines;
  if (before === undefined) {
    console.log(`${name}: ${lines} code lines (no baseline)`);
    failures.push(`${name} has no baseline`);
    continue;
  }
  const allowance = Math.max(
    Math.round((before * baseline.growthPercent) / 100),
    baseline.growthFloor,
  );
  const delta = lines - before;
  console.log(
    `${name}: ${lines} code lines (baseline ${before}, ${delta >= 0 ? "+" : ""}${delta})`,
  );
  if (delta > allowance)
    failures.push(`${name} grew ${delta} lines, past its allowance of ${allowance}`);
  else if (delta > 0 && landed(name))
    failures.push(`${name} grew ${delta} lines in a commit after its baseline's reason`);
  else if (delta > 0) grown.push(`${name} +${delta}`);
}
if (grown.length)
  console.log(
    `Grown past the baseline, within the allowance, with no reason yet: ${grown.join(", ")}`,
  );

if (updated && reason) {
  const lines = counts[updated];
  if (lines === undefined) {
    console.error(`No package is named ${updated}.`);
    process.exit(1);
  }
  const date = new Date().toISOString().slice(0, 10);
  const packages = { ...baseline.packages, [updated]: { lines, reason } };
  writeFileSync(BASELINE, `${JSON.stringify({ ...baseline, date, packages }, null, 2)}\n`);
  console.log(`baseline updated: ${updated} at ${lines} lines in ${BASELINE}`);
} else if (failures.length) {
  console.error(
    `${failures.join("\n")}\nShrink the code, or record why it grew: node tools/size-report.ts --update <package> "<reason>".`,
  );
  process.exit(1);
}
