/**
 * `pnpm ci:local`: runs what `.github/workflows/ci.yml` runs, read from the workflow itself
 * (tools/lib/workflow.ts), on this worktree's slot, in a clean checkout of the commit at HEAD
 * (tools/lib/checkout.ts), as `actions/checkout` gives a runner: a file never added, a change not
 * committed, and `.env` are left out, and the setup action's frozen install runs there, so a
 * lockfile that does not match fails here as it does in CI. Only the slot's database and ports, and
 * the test-worker cap, come from `.env`. The checks job runs against the slot's database; the
 * browser tests against `<db>_e2e`, dropped and created again first, then migrated and seeded by
 * the workflow's own steps. Runner-only steps are skipped and listed with the reason; the oracle
 * job runs when `go` is installed. A failed step runs once more on its own, and the summary marks
 * each step pass, fail, flaky (failed, then passed alone), or skipped. Exits 1 on any failure that
 * is not flaky. The checkout is removed when every step passed, and kept, with its path printed,
 * when one did not.
 *
 * Turbo's cache is one folder outside every checkout, `~/.cache/ofrecord/turbo`
 * (`OFRECORD_TURBO_CACHE` moves it, a relative path read from where ci:local starts), which every
 * step's turbo uses through `TURBO_CACHE_DIR`, so a typecheck or build whose inputs are unchanged
 * replays its result in any worktree's gate run; a test result replays only in its own worktree,
 * since the test task hashes the slot's `DATABASE_URL`. Only ci:local uses this folder: a
 * worktree's own `pnpm turbo` uses turbo's default, the main worktree's `.turbo/cache`, and so does
 * `--here`, which never writes the gate's cache, since turbo does not hash a working copy's
 * `node_modules` or ignored files. Turbo itself keeps the
 * folder sound: it saves only a task that ran and succeeded, writes each entry under a unique
 * temporary name and renames it into place, so several runs share the folder at once, and at the
 * start of each run removes the oldest entries past `cacheMaxSize` in `turbo.json`. `pnpm
 * turbo-graph` holds that a cached result is valid only while every file its task reads is
 * unchanged, and the OpenAPI and migration checks run outside turbo, so a cached result never
 * hides them.
 *
 * Options: `--from <step>` resumes at a step id (`checks.12`) or the first step whose command
 * contains the text; `--skip-e2e` leaves out the browser tests; `--list` prints the plan only;
 * `--here` runs in this worktree as it is, uncommitted files included, for a quicker look that is
 * not the gate; `--keep` keeps the checkout; `--no-cache` runs every task cold (turbo's `--force`,
 * which still saves the fresh results).
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { cleanCheckout, uncommitted } from "./lib/checkout.ts";
import { stepEnv, turboCacheDir, turboEnv } from "./lib/step-env.ts";
import {
  type PlannedStep,
  planWorkflow,
  type Result,
  rerunCommand,
  resultOf,
  resumeFrom,
  withDatabase,
} from "./lib/workflow.ts";

const WORKFLOW = ".github/workflows/ci.yml";
const SETUP_ACTION = "./.github/actions/setup";
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const fromAt = args.indexOf("--from");
const from = fromAt === -1 ? undefined : args[fromAt + 1];
if (fromAt !== -1 && !from) {
  console.error("--from needs a step id or text: --from checks.12, or --from knip");
  process.exit(1);
}

const root = resolve(".");
const dotenv = existsSync(".env") ? parseEnv(readFileSync(".env", "utf8")) : {};
/**
 * The slot's ports, which a runner has to itself and a worktree here shares with others, and the
 * test-worker cap that lets several worktrees test at once.
 */
const slot = Object.fromEntries(
  ["OFRECORD_SLOT", "WEB_PORT", "API_PORT", "OFRECORD_TEST_WORKERS"].flatMap((k) =>
    dotenv[k] === undefined ? [] : [[k, dotenv[k] as string]],
  ),
);
const checksDb = dotenv.DATABASE_URL ?? "postgres://ofrecord:ofrecord@localhost:5432/ofrecord";
const e2eName = `${new URL(checksDb).pathname.slice(1)}_e2e`;
/** Turbo's cache, shared by the gate's runs in every worktree (tools/lib/step-env.ts). */
const turboCache = turboCacheDir(process.env, homedir());
const turbo = turboEnv({ cacheDir: turboCache, here: flag("--here"), noCache: flag("--no-cache") });
/**
 * What the chromium-shell action sets on a runner: CHROMIUM_PATH, the newest headless shell
 * Playwright installed (`pnpm --filter @ofrecord/adapter-chromium exec playwright-core install
 * chromium-headless-shell`), unless `.env` or the environment names one.
 */
function chromiumPath(): string | undefined {
  const named = process.env.CHROMIUM_PATH || dotenv.CHROMIUM_PATH;
  if (named) return named;
  for (const cache of [
    join(homedir(), "Library/Caches/ms-playwright"),
    join(homedir(), ".cache/ms-playwright"),
  ]) {
    if (!existsSync(cache)) continue;
    const shells = readdirSync(cache)
      .filter((d) => d.startsWith("chromium_headless_shell-"))
      .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
    for (const shell of shells) {
      for (const platform of readdirSync(join(cache, shell))) {
        const binary = join(cache, shell, platform, "chrome-headless-shell");
        if (existsSync(binary)) return binary;
      }
    }
  }
  return undefined;
}
const chromium = chromiumPath();

const hasGo = spawnSync("go", ["version"], { stdio: "ignore" }).status === 0;

const recreateE2e: PlannedStep = {
  id: "e2e.0",
  job: "e2e",
  needs: ["checks"],
  label: `recreate ${e2eName} (ci:local)`,
  // The worktree's compose project, which a checkout elsewhere would name differently.
  cwd: root,
  command: [
    "docker compose exec -T postgres psql -U ofrecord -d postgres -v ON_ERROR_STOP=1",
    `-c 'DROP DATABASE IF EXISTS "${e2eName}" WITH (FORCE)' -c 'CREATE DATABASE "${e2eName}"'`,
  ].join(" "),
  env: {},
};

/** One workflow step as this run treats it: as planned, or skipped by a flag or what is installed. */
function localStep(s: PlannedStep): PlannedStep {
  if (s.skip) return s;
  if (s.job === "e2e" && flag("--skip-e2e")) return { ...s, skip: "--skip-e2e" };
  if (s.job === "oracle" && !hasGo) return { ...s, skip: "go is not installed" };
  return s;
}

function plan(): PlannedStep[] {
  const steps = planWorkflow(readFileSync(WORKFLOW, "utf8"), ["checks", "e2e", "oracle"], {
    checks: checksDb,
    e2e: withDatabase(checksDb, e2eName),
  });
  const firstE2e = steps.findIndex((s) => s.job === "e2e");
  steps.splice(firstE2e, 0, recreateE2e);
  const planned = steps.map(localStep);
  if (!from) return planned;
  // A fresh checkout has no install: the setup runs whatever step the run resumes at.
  return resumeFrom(planned, from).map((s) => {
    if (flag("--here") || !s.label.startsWith(SETUP_ACTION) || !s.skip?.startsWith("before"))
      return s;
    const { skip: _skipped, ...unskipped } = s;
    return unskipped;
  });
}

/** Runs one command in `base` as a GitHub runner's bash does: errexit and pipefail. */
function run(base: string, step: PlannedStep, command: string): boolean {
  console.log(`\n▶ ${step.id}  ${command}${step.cwd ? `  (in ${step.cwd})` : ""}`);
  const cwd = step.cwd && isAbsolute(step.cwd) ? step.cwd : join(base, step.cwd ?? ".");
  const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", command], {
    cwd,
    env: stepEnv(process.env, slot, chromium ? { CHROMIUM_PATH: chromium } : {}, turbo, step.env),
    stdio: "inherit",
  });
  return result.status === 0;
}

const steps = plan();
console.log(
  `Turbo's cache: ${turbo.TURBO_CACHE_DIR ?? "turbo's default (--here never writes the gate's shared cache)"}${flag("--no-cache") ? ", not read (--no-cache), so every task runs" : ""}.`,
);
if (flag("--list")) {
  for (const s of steps)
    console.log(`${s.id.padEnd(10)} ${s.skip ? `skip (${s.skip})` : "run "}  ${s.label}`);
  process.exit(0);
}

/** Where the steps run: a clean checkout of HEAD; with `--here`, the worktree itself. */
function workspace(): { base: string; sha?: string } {
  const left = uncommitted(root);
  if (flag("--here")) {
    if (left.length > 0)
      console.warn(
        `Note: --here runs ${left.length} uncommitted path(s) CI would not see. Without --here, ci:local runs the commit alone.`,
      );
    return { base: root };
  }
  const { dir, sha } = cleanCheckout(root);
  console.log(`Running commit ${sha.slice(0, 12)} in a clean checkout at ${dir}.`);
  if (left.length > 0) {
    console.log(`Left out, as CI would leave them out (${left.length} uncommitted):`);
    for (const path of left.slice(0, 10)) console.log(`  ${path}`);
    if (left.length > 10) console.log(`  and ${left.length - 10} more`);
  }
  return { base: dir, sha };
}
const { base, sha } = workspace();
console.log(
  chromium
    ? `CHROMIUM_PATH=${chromium}`
    : "No Chromium headless shell found: the PDF tests fail as they do in CI without one.",
);

const results: { step: PlannedStep; result: Result; seconds: number }[] = [];
const failedJobs = () => new Set(results.filter((r) => r.result === "fail").map((r) => r.step.job));
for (const step of steps) {
  const waitsOn = step.needs.find((job) => failedJobs().has(job));
  if (waitsOn && !step.skip) step.skip = `needs ${waitsOn}, which failed`;
  if (step.skip || !step.command) {
    results.push({ step, result: "skipped", seconds: 0 });
    continue;
  }
  const started = performance.now();
  const first = run(base, step, step.command);
  const rerun = first ? undefined : run(base, step, rerunCommand(step.command));
  results.push({
    step,
    result: resultOf(first, rerun),
    seconds: Math.round((performance.now() - started) / 1000),
  });
}

console.log("\nci:local summary");
for (const { step, result, seconds } of results) {
  const detail = result === "skipped" ? `(${step.skip})` : `${seconds}s`;
  console.log(`${result.padEnd(8)} ${step.id.padEnd(10)} ${step.label}  ${detail}`);
}
const count = (r: Result) => results.filter((x) => x.result === r).length;
console.log(
  `\n${count("pass")} passed, ${count("flaky")} flaky, ${count("fail")} failed, ${count("skipped")} skipped${sha ? ` at ${sha.slice(0, 12)}` : ""}`,
);
if (sha) {
  if (count("fail") > 0 || flag("--keep"))
    console.log(`The checkout is kept at ${base}. Once read, remove it: rm -rf ${base}`);
  else rmSync(base, { recursive: true, force: true });
}
process.exit(count("fail") > 0 ? 1 : 0);
