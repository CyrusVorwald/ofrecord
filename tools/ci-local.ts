/**
 * `pnpm ci:local`: runs what `.github/workflows/ci.yml` runs, read from the workflow itself
 * (tools/lib/workflow.ts), on this worktree's slot, in a clean checkout of the commit at HEAD
 * (tools/lib/checkout.ts), as `actions/checkout` gives a runner: a file never added, a change not
 * committed, and `.env` are left out, and the setup action's frozen install runs there, so a
 * lockfile that does not match fails here as it does in CI. Only the slot's database and ports, and
 * the test-worker cap, come from `.env`. The checks job runs against the workflow's own
 * `TEST_DATABASE_URL`, the compose test cluster `postgres-test`, as CI does: its tests use it only
 * to reach the cluster and each makes a database of its own, so the test results hash the same in
 * every worktree. The browser tests run against the slot's `<db>_e2e`, dropped and created again
 * first, then migrated and seeded by the workflow's own steps. Runner-only steps are skipped and
 * listed with the reason. A failed step runs once more on its own, and the summary marks each step
 * pass, fail, flaky (failed, then passed alone), or skipped. Exits 1 on any failure that is not
 * flaky. The checkout is removed when every step passed, and kept, with its path printed, when one
 * did not.
 *
 * Turbo's cache is one folder outside every checkout, `~/.cache/ofrecord/turbo`
 * (`OFRECORD_TURBO_CACHE` moves it, a relative path read from where ci:local starts), which every
 * step's turbo uses through `TURBO_CACHE_DIR`, so a typecheck or build whose inputs are unchanged
 * replays its result in any worktree's gate run, a test's too, since every worktree's checks job
 * hashes the same `TEST_DATABASE_URL`. Only ci:local uses this folder: a worktree's own `pnpm
 * turbo` uses its own `.turbo/cache` (turbo.json's `cacheDir`; without it turbo shares the main
 * worktree's, and replayed one lane's test log in another), and so does `--here`, which
 * never writes the gate's cache, since turbo does not hash a working copy's `node_modules` or
 * ignored files. Turbo itself keeps the folder sound: it saves only a task that ran and succeeded,
 * writes each entry under a unique temporary name and renames it into place, so several runs share
 * the folder at once, and at the start of each run removes the oldest entries past `cacheMaxSize`
 * in `turbo.json`. `pnpm turbo-graph` holds that a cached result is valid only while every file its
 * task reads is unchanged, and the OpenAPI and migration checks run outside turbo, so a cached
 * result never hides them.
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
import { parseArgs, parseEnv } from "node:util";
import { cleanCheckout, uncommitted } from "./lib/checkout.ts";
import { turboCacheDir } from "./lib/step-env.ts";
import {
  type PlannedStep,
  planLocal,
  type Result,
  rerunCommand,
  resultOf,
  skipAfterFailure,
  withDatabase,
} from "./lib/workflow.ts";

const WORKFLOW = ".github/workflows/ci.yml";
const { values: flags } = parseArgs({
  options: {
    from: { type: "string" },
    "skip-e2e": { type: "boolean" },
    list: { type: "boolean" },
    here: { type: "boolean" },
    keep: { type: "boolean" },
    "no-cache": { type: "boolean" },
  },
});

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
/** The slot's database, which names the browser tests' own, `<db>_e2e`. */
const slotDb = dotenv.DATABASE_URL ?? "postgres://ofrecord:ofrecord@localhost:5432/ofrecord";
const e2eName = `${new URL(slotDb).pathname.slice(1)}_e2e`;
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

const steps = planLocal(
  readFileSync(WORKFLOW, "utf8"),
  (action) => readFileSync(join(action, "action.yml"), "utf8"),
  {
    databases: { e2e: withDatabase(slotDb, e2eName) },
    e2eName,
    root,
    ...(flags.from !== undefined && { from: flags.from }),
    skipE2e: flags["skip-e2e"] === true,
    here: flags.here === true,
    noCache: flags["no-cache"] === true,
    /** Turbo's cache, shared by the gate's runs in every worktree (tools/lib/step-env.ts). */
    cacheDir: turboCacheDir(process.env, homedir()),
  },
);

/** Runs one command in `base` in the bash GitHub would give the step. */
function run(base: string, step: PlannedStep, command: string): boolean {
  console.log(`\n▶ ${step.id}  ${command}${step.cwd ? `  (in ${step.cwd})` : ""}`);
  const cwd = step.cwd && isAbsolute(step.cwd) ? step.cwd : join(base, step.cwd ?? ".");
  const result = spawnSync("bash", [...step.bash, "-c", command], {
    cwd,
    // The process's, the slot's, what the run adds, then the step's own (turbo's under the workflow's).
    env: { ...process.env, ...slot, ...(chromium && { CHROMIUM_PATH: chromium }), ...step.env },
    stdio: "inherit",
  });
  return result.status === 0;
}

const cacheDir = steps.find((s) => s.env.TURBO_CACHE_DIR)?.env.TURBO_CACHE_DIR;
console.log(
  `Turbo's cache: ${cacheDir ?? "turbo's default (--here never writes the gate's shared cache)"}${flags["no-cache"] ? ", not read (--no-cache), so every task runs" : ""}.`,
);
if (flags.list) {
  for (const s of steps)
    console.log(`${s.id.padEnd(10)} ${s.skip ? `skip (${s.skip})` : "run "}  ${s.label}`);
  process.exit(0);
}

/** Where the steps run: a clean checkout of HEAD; with `--here`, the worktree itself. */
function workspace(): { base: string; sha?: string } {
  const left = uncommitted(root);
  if (flags.here) {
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
  const afterFailure = step.skip ? undefined : skipAfterFailure(step, failedJobs());
  if (afterFailure) step.skip = afterFailure;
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
  if (count("fail") > 0 || flags.keep)
    console.log(`The checkout is kept at ${base}. Once read, remove it: rm -rf ${base}`);
  else rmSync(base, { recursive: true, force: true });
}
process.exit(count("fail") > 0 ? 1 : 0);
