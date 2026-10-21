/**
 * Reads `.github/workflows/ci.yml` into the steps `pnpm ci:local` runs (tools/ci-local.ts), so the
 * local gate and CI never drift: every `run:` step of the jobs it names, in order, with the job's
 * environment, and every step that only makes sense on a GitHub runner skipped with the reason.
 * Pure: the caller supplies the workflow text and the slot's database, and runs what this plans.
 */
import { parse } from "yaml";
import { SETUP_COMMAND } from "./checkout.ts";

interface WorkflowStep {
  name?: string;
  run?: string;
  uses?: string;
  if?: string;
  "working-directory"?: string;
}
interface WorkflowJob {
  needs?: string | string[];
  env?: Record<string, string | number>;
  steps?: WorkflowStep[];
}
interface Workflow {
  env?: Record<string, string | number>;
  jobs?: Record<string, WorkflowJob>;
}

/** One step as `ci:local` runs it, or skips it and says why. */
export interface PlannedStep {
  /** `<job>.<n>`, counted from 1 over the job's steps as the workflow lists them. */
  id: string;
  job: string;
  /** The jobs this step's job waits on (`needs`): it does not run when one of them failed. */
  needs: string[];
  /** The command, or the action the step uses. */
  label: string;
  command?: string;
  /** Relative to the repository root. */
  cwd?: string;
  env: Record<string, string>;
  skip?: string;
  /**
   * A step ci:local runs itself in place of a command: restoring turbo's cache where CI's
   * `actions/cache` step restores it, or saving it, as that action's post step does at job end.
   */
  cache?: "restore" | "save";
}

/** Where `ci:local` points the jobs' databases: the slot's, from `.env`. */
export interface LocalDatabases {
  /** The checks job's database: the slot's own (`DATABASE_URL` in `.env`). */
  checks: string;
  /** The browser tests' database, recreated before the job: the slot's `<db>_e2e`. */
  e2e: string;
}

/**
 * Why a GitHub action is not run here, by the action's name without its version. An action this
 * list does not name is skipped as unknown, and the workflow test fails on it, so a new one is
 * given its local meaning here before it lands.
 */
const actionSkips: Record<string, string> = {
  "actions/checkout": "ci:local runs in a clean checkout of the commit, made before the first step",
  "./.github/actions/chromium-shell":
    "uses the browsers Playwright installed on this machine, and CHROMIUM_PATH the newest headless shell in its cache",
  "actions/setup-go": "uses the go on PATH",
  "actions/upload-artifact": "the results stay in apps/web/test-results",
};

/** The actions that run here as a command: the setup action's Node check and frozen install. */
const actionCommands: Record<string, string> = {
  "./.github/actions/setup": SETUP_COMMAND,
};

const actionOf = (step: WorkflowStep) => step.uses?.replace(/@.*$/, "");

/** The action whose cache ci:local restores and saves itself (tools/lib/turbo-cache.ts). */
const CACHE_ACTION = "actions/cache";

/** The reason a step does not run here, or undefined when it does. */
export function skipReason(step: WorkflowStep): string | undefined {
  if (step.if !== undefined) return `runs only when CI's \`if: ${step.if}\` holds`;
  if (step.uses !== undefined) {
    const action = step.uses.replace(/@.*$/, "");
    if (action in actionCommands || action === CACHE_ACTION) return undefined;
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

/** A database URL with another database name. */
export const withDatabase = (url: string, name: string): string => {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.href;
};

const strings = (env: Record<string, string | number> | undefined): Record<string, string> =>
  Object.fromEntries(Object.entries(env ?? {}).map(([k, v]) => [k, String(v)]));

/**
 * The steps of `jobs`, in the order given, each with the workflow's and its job's environment and
 * `DATABASE_URL` pointed at the slot's database for that job.
 */
export function planWorkflow(
  text: string,
  jobs: readonly string[],
  databases: LocalDatabases,
): PlannedStep[] {
  const workflow = parse(text) as Workflow;
  return jobs.flatMap((job) => {
    const spec = workflow.jobs?.[job];
    if (!spec) throw new Error(`The workflow has no job named ${job}.`);
    const env: Record<string, string> = { ...strings(workflow.env), ...strings(spec.env) };
    if ("DATABASE_URL" in env) env.DATABASE_URL = job === "e2e" ? databases.e2e : databases.checks;
    const needs = spec.needs === undefined ? [] : [spec.needs].flat();
    return (spec.steps ?? []).map((step, i): PlannedStep => {
      const skip = skipReason(step);
      const command = step.run ?? actionCommands[actionOf(step) ?? ""];
      return {
        id: `${job}.${i + 1}`,
        job,
        needs,
        label: (step.run ?? step.uses ?? step.name ?? "").trim().split("\n").join(" && "),
        ...(command !== undefined && { command }),
        ...(step["working-directory"] !== undefined && { cwd: step["working-directory"] }),
        env,
        ...(skip !== undefined && { skip }),
        ...(skip === undefined && actionOf(step) === CACHE_ACTION && { cache: "restore" as const }),
      };
    });
  });
}

/**
 * The steps from `from` on: a step id (`checks.12`), or text its label contains (`knip`), the first
 * match. Earlier steps are skipped with the reason.
 */
export function resumeFrom(steps: PlannedStep[], from: string): PlannedStep[] {
  const at = steps.findIndex((s) => s.id === from);
  const start = at !== -1 ? at : steps.findIndex((s) => s.label.includes(from));
  if (start === -1) throw new Error(`No step is ${from} or contains it.`);
  return steps.map((s, i) => (i < start && !s.skip ? { ...s, skip: `before --from ${from}` } : s));
}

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
