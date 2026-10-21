/**
 * `pnpm ci:local`: runs what `.github/workflows/ci.yml` runs, read from the workflow itself
 * (tools/lib/workflow.ts), on this worktree's slot, in a clean checkout of the commit at HEAD
 * (tools/lib/checkout.ts), as `actions/checkout` gives a runner: a file never added, a change not
 * committed, and `.env` are left out, and the setup action's frozen install runs there, so a
 * lockfile that does not match fails here as it does in CI. Only the slot's database and ports come
 * from `.env`. The checks job runs against the slot's database; the browser tests against
 * `<db>_e2e`, dropped and created again first, then migrated and seeded by the workflow's own
 * steps. Runner-only steps are skipped and listed with the reason; the oracle job runs when `go` is
 * installed. A failed step runs once more on its own, and the summary marks each step pass, fail,
 * flaky (failed, then passed alone), or skipped. Exits 1 on any failure that is not flaky. The
 * checkout is removed when every step passed, and kept, with its path printed, when one did not.
 *
 * Turbo's cache is kept between runs as CI's `actions/cache` keeps it (tools/lib/turbo-cache.ts):
 * at the cache step, the checkout's `.turbo` is restored from `~/.cache/ofrecord/ci-turbo`
 * (`OFRECORD_CI_CACHE`), this commit's entry or else the newest; as the checks job's last step it
 * is saved under the commit, only when no checks step failed, as the action's post step saves only
 * after a job that passed. The least recently used entries past 10 GB are evicted. `pnpm
 * turbo-graph` holds that a cached result is valid only while every file its package reads is
 * unchanged, and the OpenAPI and migration checks run outside turbo, so a restored cache never
 * hides them.
 *
 * Options: `--from <step>` resumes at a step id (`checks.12`) or the first step whose command
 * contains the text, restoring the cache first; `--skip-e2e` leaves out the browser tests;
 * `--list` prints the plan only; `--here` runs in this worktree as it is, uncommitted files and its
 * own `.turbo` included, for a quicker look that is not the gate; `--keep` keeps the checkout;
 * `--no-cache` neither restores nor saves, so every task runs cold.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { cleanCheckout, uncommitted } from "./lib/checkout.ts";
import { cacheDirectory, cacheKey, restoreCache, saveCache } from "./lib/turbo-cache.ts";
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
/** The slot's ports, which a runner has to itself and a worktree here shares with others. */
const slot = Object.fromEntries(
  ["OFRECORD_SLOT", "WEB_PORT", "API_PORT"].flatMap((k) =>
    dotenv[k] === undefined ? [] : [[k, dotenv[k] as string]],
  ),
);
const checksDb = dotenv.DATABASE_URL ?? "postgres://ofrecord:ofrecord@localhost:5432/ofrecord";
const e2eName = `${new URL(checksDb).pathname.slice(1)}_e2e`;
const cacheDir = cacheDirectory(process.env, homedir());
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

/** The cache action's post step, which saves `.turbo` when the checks job passed. */
const saveStep: PlannedStep = {
  id: "checks.save",
  job: "checks",
  needs: [],
  label: `save .turbo to ${cacheDir} (actions/cache post step)`,
  env: {},
  cache: "save",
};

/** Why the cache steps do not run, or undefined when they do. */
const cacheSkip = flag("--no-cache")
  ? "--no-cache"
  : flag("--here")
    ? "--here runs on the worktree's own .turbo"
    : undefined;

/** One workflow step as this run treats it: as planned, or skipped by a flag or what is installed. */
function localStep(s: PlannedStep): PlannedStep {
  if (s.skip) return s;
  if (s.cache && cacheSkip) return { ...s, skip: cacheSkip };
  if (s.cache === "restore") return { ...s, label: `${s.label}: restore .turbo from ${cacheDir}` };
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
  steps.splice(firstE2e, 0, saveStep, recreateE2e);
  const planned = steps.map(localStep);
  if (!from) return planned;
  // A fresh checkout has no install and no .turbo: the setup and the restore run whatever step
  // the run resumes at.
  return resumeFrom(planned, from).map((s) => {
    const runsFirst = s.label.startsWith(SETUP_ACTION) || s.cache === "restore";
    if (flag("--here") || !runsFirst || !s.skip?.startsWith("before")) return s;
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
    env: {
      ...process.env,
      ...slot,
      ...(chromium ? { CHROMIUM_PATH: chromium } : {}),
      ...step.env,
    },
    stdio: "inherit",
  });
  return result.status === 0;
}

const steps = plan();
if (flag("--list")) {
  for (const s of steps)
    console.log(`${s.id.padEnd(11)} ${s.skip ? `skip (${s.skip})` : "run "}  ${s.label}`);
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

/** Restores `.turbo` into the checkout, as the cache action does at its step, and says what. */
function restoreTurbo(turbo: string, key: string): string {
  const restored = restoreCache(cacheDir, key, turbo);
  if (restored.hit === "miss") return "No cache entry yet: every task runs.";
  return `Restored ${restored.key}, ${restored.hit === "exact" ? "this commit's own entry" : "the newest entry"}.`;
}

/** Saves the checkout's `.turbo`, as the cache action's post step does, and says what. */
function saveTurbo(turbo: string, key: string): string {
  const saved = saveCache(cacheDir, key, turbo);
  if (!saved.saved) return `Not saved: ${saved.why}.`;
  const evicted =
    saved.evicted.length > 0 ? ` Evicted past 10 GB: ${saved.evicted.join(", ")}.` : "";
  return `Saved ${key}, ${(saved.bytes / 1024 ** 2).toFixed(0)} MB.${evicted}`;
}

/**
 * Runs a cache step in the checkout. A cache that cannot be read or written is a warning, as it is
 * in the action, never a failure.
 */
function runCache(step: PlannedStep): void {
  console.log(`\n▶ ${step.id}  ${step.label}`);
  const turbo = join(base, ".turbo");
  const key = cacheKey(sha ?? "");
  try {
    console.log(step.cache === "restore" ? restoreTurbo(turbo, key) : saveTurbo(turbo, key));
  } catch (error) {
    console.warn(`Warning: ${error instanceof Error ? error.message : error}`);
  }
}

const results: { step: PlannedStep; result: Result; seconds: number }[] = [];
const failedJobs = () => new Set(results.filter((r) => r.result === "fail").map((r) => r.step.job));
for (const step of steps) {
  const waitsOn = step.needs.find((job) => failedJobs().has(job));
  if (waitsOn && !step.skip) step.skip = `needs ${waitsOn}, which failed`;
  // The cache action's post step runs only when the job succeeded (`post-if: success()`).
  if (step.cache === "save" && !step.skip && failedJobs().has(step.job))
    step.skip = "a checks step failed, and CI's cache action saves only after a job that passed";
  if (step.cache && !step.skip) {
    const started = performance.now();
    runCache(step);
    results.push({
      step,
      result: "pass",
      seconds: Math.round((performance.now() - started) / 1000),
    });
    continue;
  }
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
  console.log(`${result.padEnd(8)} ${step.id.padEnd(11)} ${step.label}  ${detail}`);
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
