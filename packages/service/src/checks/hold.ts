import { heldPrompt, heldSentence, overrideConfirmation, refusals } from "@ofrecord/engine";
import type {
  CheckRunView,
  ChecksCeiling,
  Decide,
  HeldCheck,
  Refusal,
  StoredCheckOverride,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { invalidFields, isServiceError, type ServiceError } from "../errors.ts";
import { readProject, refuseIfArchived } from "../projects.ts";
import type { CallerContext, OperationContext, ServiceDeps } from "../registry/definition.ts";
import { runAs } from "../registry/execute.ts";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { above, checksCeilingInForce } from "./ceiling.ts";
import { planRuns, type RunsInput } from "./inputs.ts";
import { newestRun, runPlanned } from "./operations.ts";
import { settingInForce } from "./run.ts";
import type { Planned } from "./sources.ts";
import { askTextOf, storedRun, viewsOf } from "./views.ts";

export type { RunsInput };

/**
 * Holding a submission (docs/assisted-submission.md, Holding a submission): a `require` Check in
 * scope of a submit holds it until its run over the current inputs raised no concern, or a person
 * gives a reason. The runs a submit lacks are asked for before its transaction opens; under the
 * lock the rows are read again and the hashes compared, and no model is called.
 */
type Given = NonNullable<z.output<typeof Decide>["check_overrides"]>[number];
export type Refuse = (refusal: Refusal, details?: Record<string, unknown>) => ServiceError;

/** What a submit rested on, for its history entry and the runs a new Case gains. */
export interface Held {
  /** Its `require` runs, and a Check's Decision its `decide` runs, which the Decision names. */
  runIds: string[];
  /** Every run that counted, `advise` included, which the entry names so each can be scored (A8). */
  counted: string[];
  overrides: StoredCheckOverride[];
}

/** One Check in scope of a submit, its setting in force, and the run that counts for it, if any. */
export interface Standing {
  planned: Planned;
  setting: ChecksCeiling;
  run: CheckRunView | null;
}

/** Whether a Check may hold a submit: its setting in force is above advise. */
export const mayHold = (s: Standing) => above(s.setting, "advise");
/** A concern, or a Check that could not run; a Return's ask holds on a concern alone (Return asks). */
export const raised = (run: CheckRunView | null) =>
  run?.result === "concern" || (run?.result === "unavailable" && run.attached_to !== "return_ask");

/**
 * Each Check in scope with the newest run that counts: over the same inputs, Check version, and
 * setting in force, on this Case or asked for by this Actor on none; with `blind`, a hidden result
 * left out, as a read shows it. Null where Checks are off.
 */
export async function standing(
  ctx: OperationContext,
  scope: RunsInput,
  { blind = false } = {},
): Promise<Standing[] | null> {
  const { ceiling } = await checksCeilingInForce(ctx.tx, ctx, ctx.session.organizationId);
  if (ceiling === "off") return null;
  const planned = (await planRuns(ctx.tx, scope)).map((p) => ({ ...p, moment: "submit" as const }));
  const ids: (string | null)[] = [];
  for (const p of planned) ids.push(await newestRun(ctx.tx, p, ctx.actor.id, { ceiling }));
  const views = await viewsOf(
    ctx.tx,
    ids.filter((id) => id !== null),
    blind,
  );
  return planned.map((p, i) => ({
    planned: p,
    setting: settingInForce(p, ceiling),
    run: views.find((v) => v.id === ids[i]) ?? null,
  }));
}

/** One entry per run, the first: two identical files share one run. */
export const unique = (found: Standing[]) =>
  found.filter((s, i) => found.findIndex((t) => t.run?.id === s.run?.id) === i);

/** A Return's ask, or a Check one names. */
const asked = (p: Planned) => p.attachedTo === "return_ask" || p.askedBy !== undefined;

const unlessRefused = (error: unknown) => {
  if (isServiceError(error)) return null;
  throw error;
};

/**
 * Before a submit's transaction (its `prepare`): asks, as `run-checks` does but unlimited, for each
 * `require` Check in scope whose counting run no reason names, so the hold under the lock reads
 * rows only. A dry run, an archived Project, and a `scope` of null (a body that submits nothing, or
 * a caller who could not submit) ask nothing.
 */
export async function prepareHold(
  deps: ServiceDeps,
  caller: CallerContext,
  command: "start-case" | "decide",
  input: { project_id: string; check_overrides?: Given[] | undefined },
  scope: (ctx: OperationContext) => Promise<RunsInput | null>,
): Promise<undefined> {
  if (caller.dryRun) return undefined;
  const named = new Set(input.check_overrides?.map((o) => o.check_run_id));
  const missing = await runAs(deps, caller, command, async (ctx) => {
    // What refuses the caller is the command's to answer, under the lock, as it always does.
    const found = await readProject(ctx.tx, input.project_id, { lock: false, visible: true })
      .then(refuseIfArchived)
      .then(() => scope(ctx))
      .then((scoped) => scoped && standing(ctx, scoped))
      .catch(unlessRefused);
    // A reason answers the run it names, which is not asked again; a Return's asks, and the
    // Checks they name, are checked at either setting.
    return (found ?? [])
      .filter((s) => (mayHold(s) || asked(s.planned)) && !named.has(s.run?.id ?? ""))
      .map((s) => s.planned);
  });
  if (missing.length) await runPlanned(deps, caller, missing);
  return undefined;
}

/** A run that holds a submit, as `check-held` lists it and the emailed page asks for its reason. */
export const heldCheck = (run: CheckRunView): HeldCheck => ({
  check_run_id: run.id,
  check_id: run.check_id,
  check_name: run.check_name,
  requirement_id: run.requirement_id,
  requirement_name: run.requirement_name,
  result: run.result as HeldCheck["result"],
  ask_id: run.ask_id,
  sentence: heldSentence(storedRun(run)),
  prompt: heldPrompt(storedRun(run)),
});

type NamedRun = { id: string; check_id: string; process_version_id: string };

/**
 * Under the lock (for `start-case`, before the Case exists): the rows read again and the hashes
 * compared. A reason naming no run of a Check in scope, or a second reason for one Check, is a 400;
 * a Check whose run no longer counts, or a reason naming a run that does not count, is
 * `check-stale`; a concern or a run that could not run without a reason is `check-held` with the
 * list. Otherwise what the submit rested on; reasons on a Check that does not hold, on a body that
 * submits nothing, or with Checks off are dropped.
 */
export async function holdUnderLock(
  ctx: OperationContext,
  scope: RunsInput | null,
  given: Given[] | undefined,
  refuse: Refuse,
): Promise<Held | undefined> {
  const found = scope && (await standing(ctx, scope));
  if (!found) return undefined;
  const named = await rows<NamedRun>(
    ctx.tx,
    sql`SELECT id, check_id, process_version_id FROM check_runs
         WHERE id = ANY(${uuidArray((given ?? []).map((o) => o.check_run_id))})`,
  );
  const reasons = (given ?? []).map((o) => ({
    ...o,
    run: named.find((r) => r.id === o.check_run_id),
  }));
  const ofCheck = (run: NamedRun | undefined) => (s: Standing) =>
    s.planned.check.id === run?.check_id && s.planned.processVersionId === run.process_version_id;
  const outside = reasons.flatMap((o, i) =>
    found.some(ofCheck(o.run))
      ? []
      : [
          {
            path: ["check_overrides", i, "check_run_id"],
            message: "That check run is not one this submit rests on.",
          },
        ],
  );
  if (outside.length) throw invalidFields(outside);
  if (new Set(reasons.map((o) => o.run?.check_id)).size < reasons.length)
    throw invalidFields([{ path: ["check_overrides"], message: "Each check takes one reason." }]);
  const holding = found.filter(mayHold);
  const stale = reasons.some(
    (o) => holding.some(ofCheck(o.run)) && !holding.some((s) => s.run?.id === o.check_run_id),
  );
  if (stale || holding.some((s) => !s.run)) throw refuse(refusals.checkStale());
  const runs = unique(holding).flatMap((s) =>
    s.run ? [{ run: s.run, reason: reasons.find((o) => ofCheck(o.run)(s)) }] : [],
  );
  const held = runs.filter((r) => raised(r.run) && !r.reason);
  if (held.length)
    throw refuse(refusals.checkHeld(held.length), { checks: held.map((r) => heldCheck(r.run)) });
  return {
    runIds: runs.map((r) => r.run.id),
    counted: unique(found).flatMap((s) => (s.run ? [s.run.id] : [])),
    overrides: runs.flatMap(({ run, reason }) =>
      raised(run) && reason
        ? [
            {
              check_run_id: run.id,
              check_id: run.check_id,
              reason_kind: reason.reason_kind,
              reason: reason.reason || null,
            },
          ]
        : [],
    ),
  };
}

/**
 * The confirmation's sentences for the reasons a submit carries, naming the runs the caller reads,
 * a Return's ask by its sentence.
 */
export async function overridesConfirmed(
  tx: Tx,
  given: Given[] | undefined,
): Promise<string | undefined> {
  if (!given) return undefined;
  const names = await rows<{ id: string; name: string; ask: string | null }>(
    tx,
    sql`SELECT r.id, r.check_snapshot->>'name' AS name, ${askTextOf} AS ask FROM check_runs r
         WHERE r.id = ANY(${uuidArray(given.map((o) => o.check_run_id))})`,
  );
  return overrideConfirmation(
    given.flatMap((o) => {
      const run = names.find((n) => n.id === o.check_run_id);
      return run
        ? [
            {
              name: run.name,
              ask: run.ask ?? undefined,
              reasonKind: o.reason_kind,
              reason: o.reason,
            },
          ]
        : [];
    }),
  );
}
