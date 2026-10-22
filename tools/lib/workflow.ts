/**
 * Reads `.github/workflows/ci.yml` into the steps `pnpm ci:local` runs (tools/ci-local.ts), so the
 * local gate and CI never drift: every `run:` step of the jobs it names, in order, with the job's
 * environment and its own, in the shell GitHub would give it, and every step that only makes sense
 * on a GitHub runner skipped with the reason. A composite action of this repository (`uses: $/…`, or `./…`) is read from
 * its `action.yml` and planned step by step under the same rules, as GitHub runs it. A step key or
 * a job setting this reader does not model is refused, as an unknown action is, so nothing in the
 * workflow is silently dropped here. Pure: the caller supplies the workflow text, a reader for the
 * local actions, and the run's flags and slot, and runs what this plans.
 */
import { parse } from "yaml";
import { turboEnv } from "./step-env.ts";

interface WorkflowStep {
  name?: string;
  run?: string;
  uses?: string;
  with?: Record<string, string | number | boolean>;
  if?: string;
  env?: Record<string, string | number>;
  shell?: string;
  "working-directory"?: string;
}
/** Every step key the planner reads; any other is refused. */
const STEP_KEYS = new Set([
  "name",
  "run",
  "uses",
  "with",
  "if",
  "env",
  "shell",
  "working-directory",
]);
interface WorkflowJob {
  needs?: string | string[];
  env?: Record<string, string | number>;
  defaults?: unknown;
  steps?: WorkflowStep[];
}
interface Workflow {
  env?: Record<string, string | number>;
  jobs?: Record<string, WorkflowJob>;
}
interface CompositeAction {
  runs?: { using?: string; steps?: WorkflowStep[] };
}

/** One step as `ci:local` runs it, or skips it and says why. */
export interface PlannedStep {
  /**
   * `<job>.<n>`, counted from 1 over the job's steps as the workflow lists them; a local action's
   * own steps are `<job>.<n>.<m>`.
   */
  id: string;
  job: string;
  /** The jobs this step's job waits on (`needs`): it does not run when one of them failed. */
  needs: string[];
  /** The command, or the action the step uses. */
  label: string;
  command?: string;
  /** Bash's options before `-c`, as GitHub sets them for the step's `shell`. */
  bash: string[];
  /** Relative to the repository root. */
  cwd?: string;
  env: Record<string, string>;
  skip?: string;
  /** A step of the setup a fresh checkout needs, which a run resumed with `--from` still runs. */
  setup?: true;
}

/** Where `ci:local` points the jobs' databases. */
export interface LocalDatabases {
  /** The checks job's, when not the workflow's own: unset, the job keeps its `DATABASE_URL`. */
  checks?: string;
  /** The browser tests' database, recreated before the job: the slot's `<db>_e2e`. */
  e2e: string;
}

/** A local action's `action.yml`, by the path its `uses:` names. */
export type ActionReader = (path: string) => string;

/**
 * Why a GitHub action is not run here, by the action's name without its version. An action this
 * list does not name, and that is not a local composite action or in `actionCommands`, is skipped
 * as unknown, and the workflow test fails on it, so a new one is given its local meaning here
 * before it lands.
 */
const actionSkips: Record<string, string> = {
  "actions/checkout": "ci:local runs in a clean checkout of the commit, made before the first step",
  "actions/cache": "turbo reads and writes the shared cache folder itself (TURBO_CACHE_DIR)",
  "./.github/actions/chromium-shell":
    "uses the browsers Playwright installed on this machine, and CHROMIUM_PATH the newest headless shell in its cache",
  "actions/setup-go": "uses the go on PATH",
  "pnpm/action-setup": "uses the pnpm on PATH",
  "actions/upload-artifact": "the results stay in apps/web/test-results",
};

/** The actions that run here as a command, from the step's `with`. */
const actionCommands: Record<string, (inputs: WorkflowStep["with"]) => string> = {
  // The Node on PATH must be the major the version file pins, as setup-node would install it.
  "actions/setup-node": (inputs) => {
    const file = String(inputs?.["node-version-file"] ?? ".node-version");
    return [
      `required="v$(cut -d. -f1 ${file})"`,
      'running="$(node --version | cut -d. -f1)"',
      `[ "$running" = "$required" ] || { echo "Node $running runs here; ${file} pins $required."; exit 1; }`,
    ].join("\n");
  },
};

/**
 * The action a step uses, without its version; an action of this repository, named by GitHub's
 * self-repository form (`$/.github/actions/setup`), as the path from the root it is here.
 */
const actionOf = (step: WorkflowStep) => step.uses?.replace(/@.*$/, "").replace(/^\$\//, "./");
const isLocalAction = (action: string | undefined) =>
  action?.startsWith("./") === true && !(action in actionSkips);

/** The reason a step does not run here, or undefined when it does. */
export function skipReason(step: WorkflowStep): string | undefined {
  if (step.if !== undefined) return `runs only when CI's \`if: ${step.if}\` holds`;
  const action = actionOf(step);
  if (action !== undefined) {
    if (action in actionCommands) return undefined;
    return (
      actionSkips[action] ??
      `unknown action ${action}: give it a local meaning in tools/lib/workflow.ts`
    );
  }
  if (step.run !== undefined && /\bdocker compose up\b/.test(step.run)) {
    return "the shared docker stack is already up, and a worktree never restarts it";
  }
  if (step.run === undefined) return "a step with neither run nor uses";
  return undefined;
}

/**
 * Bash as GitHub runs a step on Linux: `bash -e` when no `shell:` is named, and with pipefail
 * and no profile for `shell: bash`; any other shell is refused.
 */
function bashFor(step: WorkflowStep, where: string): string[] {
  if (step.shell === undefined) return ["-e"];
  if (step.shell === "bash") return ["--noprofile", "--norc", "-eo", "pipefail"];
  throw new Error(`${where} runs in shell ${step.shell}, which ci:local does not model.`);
}

/** A database URL with another database name. */
export const withDatabase = (url: string, name: string): string => {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.href;
};

const strings = (env: Record<string, string | number> | undefined): Record<string, string> =>
  Object.fromEntries(Object.entries(env ?? {}).map(([k, v]) => [k, String(v)]));

const labelOf = (step: WorkflowStep) =>
  (step.run ?? step.uses ?? step.name ?? "").trim().split("\n").join(" && ");

/** One workflow or action step planned, refusing a key the planner does not read. */
function planStep(
  step: WorkflowStep,
  base: Omit<PlannedStep, "label" | "bash">,
  prefix = "",
): PlannedStep {
  const unknown = Object.keys(step).filter((k) => !STEP_KEYS.has(k));
  if (unknown.length)
    throw new Error(`${base.id} has ${unknown.join(", ")}, which ci:local does not model.`);
  const skip = skipReason(step);
  const command = step.run ?? actionCommands[actionOf(step) ?? ""]?.(step.with);
  return {
    ...base,
    label: `${prefix}${labelOf(step)}`,
    ...(command !== undefined && { command }),
    bash: bashFor(step, base.id),
    ...(step["working-directory"] !== undefined && { cwd: step["working-directory"] }),
    // A step's own env wins over its job's, as on GitHub.
    env: { ...base.env, ...strings(step.env) },
    ...(skip !== undefined && { skip }),
  };
}

/** A local composite action's steps, each planned as a setup step under the action's own id. */
function planAction(
  step: WorkflowStep,
  base: Omit<PlannedStep, "label" | "bash">,
  readAction: ActionReader,
): PlannedStep[] {
  const action = actionOf(step) as string;
  const parsed = parse(readAction(action)) as CompositeAction;
  if (parsed.runs?.using !== "composite")
    throw new Error(`${action} is not a composite action, which ci:local does not model.`);
  if (step.if !== undefined || step.with !== undefined)
    throw new Error(`${base.id} gives ${action} an if or inputs, which ci:local does not model.`);
  return (parsed.runs.steps ?? []).map((s, i) => ({
    ...planStep(
      s,
      { ...base, id: `${base.id}.${i + 1}`, env: { ...base.env, ...strings(step.env) } },
      `${action}: `,
    ),
    setup: true as const,
  }));
}

/**
 * The steps of `jobs`, in the order given, each with the workflow's, its job's, and its own
 * environment, and `DATABASE_URL` pointed at the database `databases` gives the job.
 */
export function planWorkflow(
  text: string,
  jobs: readonly string[],
  databases: LocalDatabases,
  readAction: ActionReader,
): PlannedStep[] {
  const workflow = parse(text) as Workflow;
  return jobs.flatMap((job) => {
    const spec = workflow.jobs?.[job];
    if (!spec) throw new Error(`The workflow has no job named ${job}.`);
    if (spec.defaults !== undefined)
      throw new Error(`Job ${job} sets defaults, which ci:local does not model.`);
    const env: Record<string, string> = { ...strings(workflow.env), ...strings(spec.env) };
    const database = job === "e2e" ? databases.e2e : databases.checks;
    if ("DATABASE_URL" in env && database !== undefined) env.DATABASE_URL = database;
    const needs = spec.needs === undefined ? [] : [spec.needs].flat();
    return (spec.steps ?? []).flatMap((step, i) => {
      const base = { id: `${job}.${i + 1}`, job, needs, env };
      return isLocalAction(actionOf(step))
        ? planAction(step, base, readAction)
        : [planStep(step, base)];
    });
  });
}

/**
 * The steps from `from` on: a step id (`checks.12`), or text its label contains (`knip`), the first
 * match. Earlier steps are skipped with the reason, but those `keep` holds, which run anyway.
 */
export function resumeFrom(
  steps: PlannedStep[],
  from: string,
  keep: (step: PlannedStep) => boolean = () => false,
): PlannedStep[] {
  const at = steps.findIndex((s) => s.id === from);
  const start = at !== -1 ? at : steps.findIndex((s) => s.label.includes(from));
  if (start === -1) throw new Error(`No step is ${from} or contains it.`);
  return steps.map((s, i) =>
    i < start && !s.skip && !keep(s) ? { ...s, skip: `before --from ${from}` } : s,
  );
}

/** What a `ci:local` run was asked for, and what this machine has. */
export interface LocalRun {
  databases: LocalDatabases;
  /** The browser tests' database, which ci:local drops and creates again before the e2e job. */
  e2eName: string;
  /** Where `docker compose` finds this worktree's stack. */
  root: string;
  from?: string;
  skipE2e: boolean;
  here: boolean;
  noCache: boolean;
  /** Turbo's shared cache folder for the gate's runs (tools/lib/step-env.ts). */
  cacheDir: string;
  hasGo: boolean;
}

/** The step ci:local adds before the browser tests: their database, dropped and created again. */
const recreateE2e = (run: LocalRun): PlannedStep => ({
  id: "e2e.0",
  job: "e2e",
  needs: ["checks"],
  label: `recreate ${run.e2eName} (ci:local)`,
  // The worktree's compose project, which a checkout elsewhere would name differently.
  cwd: run.root,
  command: [
    "docker compose exec -T postgres psql -U ofrecord -d postgres -v ON_ERROR_STOP=1",
    `-c 'DROP DATABASE IF EXISTS "${run.e2eName}" WITH (FORCE)' -c 'CREATE DATABASE "${run.e2eName}"'`,
  ].join(" "),
  bash: ["--noprofile", "--norc", "-eo", "pipefail"],
  env: {},
});

/**
 * Everything `ci:local` runs, in order: the workflow's checks, e2e, and oracle jobs, the e2e
 * database recreated first, each step skipped as the flags and this machine say, and turbo's cache
 * variables under each step's own environment. A run resumed with `--from` still runs the setup a
 * fresh checkout needs, but under `--here`, whose worktree is installed already.
 */
export function planLocal(text: string, readAction: ActionReader, run: LocalRun): PlannedStep[] {
  const turbo = turboEnv({ cacheDir: run.cacheDir, here: run.here, noCache: run.noCache });
  const steps = planWorkflow(text, ["checks", "e2e", "oracle"], run.databases, readAction);
  steps.splice(
    steps.findIndex((s) => s.job === "e2e"),
    0,
    recreateE2e(run),
  );
  const planned = steps.map((s): PlannedStep => {
    const local = { ...s, env: { ...turbo, ...s.env } };
    if (s.skip) return local;
    if (s.job === "e2e" && run.skipE2e) return { ...local, skip: "--skip-e2e" };
    if (s.job === "oracle" && !run.hasGo) return { ...local, skip: "go is not installed" };
    return local;
  });
  return run.from ? resumeFrom(planned, run.from, (s) => !run.here && s.setup === true) : planned;
}

/** Why a step does not run after a job it needs failed, or undefined when it runs. */
export const skipAfterFailure = (step: PlannedStep, failedJobs: ReadonlySet<string>) => {
  const waitsOn = step.needs.find((job) => failedJobs.has(job));
  return waitsOn ? `needs ${waitsOn}, which failed` : undefined;
};

/**
 * The command that runs a failed step once more on its own: the browser tests rerun only the tests
 * that failed, as Playwright's `--last-failed` reads them from its last run.
 */
export const rerunCommand = (command: string): string =>
  /\bplaywright test\b/.test(command) ? `${command} --last-failed` : command;

export type Result = "pass" | "fail" | "flaky" | "skipped";

/** A step's result from its first run and, after a failure, its rerun alone. */
export const resultOf = (first: boolean, rerun?: boolean): Result =>
  first ? "pass" : rerun ? "flaky" : "fail";
