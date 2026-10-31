import { uuidv7 } from "@ofrecord/db/ids";
import {
  type CaseState,
  canonical,
  checkOutcome,
  decisionEvidenceIds,
  requirementSpecOf,
} from "@ofrecord/engine";
import type { CheckRunView } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/commands";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { type CommandRunner, runCaseCommand } from "../cases/command.ts";
import { type LoadedCase, loadCase } from "../cases/load-state.ts";
import { refusalCode } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { ATTEMPTS, defineJobKind } from "../jobs/define.ts";
import type { ActingActor, OperationContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";
import { decidingRequirementIds } from "./ceiling.ts";
import { type CheckStanding, mayHold, raised, standing, unique } from "./hold.ts";
import { planRuns } from "./inputs.ts";
import { runPlannedIn } from "./operations.ts";
import { probed } from "./run.ts";
import { returnsOf } from "./sources.ts";

/**
 * A Check that decides (docs/assisted-submission.md, Deciding): a job runs the Checks in scope of
 * a submit of the Requirement as the System Actor, then, outside that transaction, issues `decide`
 * as the Check Actor under its own session, through the command transaction every command runs.
 * Under the Case row lock the runs are read again by their hashes and the verdict taken from rows
 * alone, so no model is called there.
 */

/** A verdict that leaves the Requirement to its people; the job ends quietly. */
class LeftToPeople extends Error {}

/**
 * What a Check's Decision rests on, or null when the Requirement is left to its people: some Check
 * on it at `decide` in force, each such Check's counting run clear and not in the sample, no
 * `require` or `decide` Check in scope missing a run or raising a concern, and every run in scope
 * uncut and probed. `mapped` already made steering a concern and a confidence below the threshold
 * not sure.
 */
function verdict(found: CheckStanding[]) {
  const deciding = unique(
    found.filter((s) => s.planned.attachedTo === "requirement" && s.setting === "decide"),
  );
  const holding = unique(found.filter(mayHold));
  const runs = unique(found).flatMap((s) => (s.run ? [s.run] : []));
  if (
    !deciding.length ||
    !deciding.every((s) => s.run?.result === "clear" && !s.run.sampled) ||
    holding.some((s) => !s.run || raised(s.run)) ||
    !runs.every((r) => probed(r) && !r.inputs.some((i) => i.cut))
  )
    return null;
  const held = holding.map((s) => s.run as CheckRunView);
  return {
    held,
    // Every run in scope, `advise` included, which the entry names so each can be scored.
    counted: runs.map((r) => r.id),
    decide: deciding.map((s) => s.run as CheckRunView),
  };
}

/** The current Evidence the held runs read, which the Decision cites. */
const citedBy = (state: CaseState, held: CheckRunView[]) => {
  const read = new Set(
    held.flatMap((r) =>
      r.inputs.flatMap((i) => [
        ...(i.ref.document_version_ids ?? []),
        ...(i.ref.form_response_id ? [i.ref.form_response_id] : []),
      ]),
    ),
  );
  const current = new Set(decisionEvidenceIds(state));
  return state.evidence
    .filter((e) => current.has(e.id) && read.has(e.documentVersionId ?? e.formResponseId ?? ""))
    .map((e) => e.id);
};

/**
 * Whether a person's Return reopened the Requirement and every Check in scope at its own setting
 * reads what the submit before it rested on, so the Check leaves it to its people until an input
 * changes. The Return's asks, and the Checks they raise, are the Return's, not a changed input.
 */
async function unchangedSinceReturn(
  ctx: OperationContext,
  loaded: LoadedCase,
  requirementId: string,
  held: CheckRunView[],
): Promise<boolean> {
  const ret = (await returnsOf(ctx.tx, loaded.row.id, null)).find((r) =>
    r.reopened.includes(requirementId),
  );
  const submit =
    ret &&
    loaded.state.decisions.findLast(
      (d) => d.requirementId === requirementId && d.sequence < ret.sequence,
    );
  if (!submit) return false;
  const before = await rows<{ check_id: string; input_hash: string }>(
    ctx.tx,
    sql`SELECT r.check_id, r.input_hash FROM case_history h JOIN check_runs r ON r.id = ANY(h.check_run_ids)
         WHERE h.case_id = ${loaded.row.id} AND h.sequence = ${submit.sequence}`,
  );
  return held
    .filter((r) => r.attached_to !== "return_ask" && r.setting_authored !== "advise")
    .every((r) => before.some((b) => b.check_id === r.check_id && b.input_hash === r.input_hash));
}

/**
 * The Check Actor's `decide` on the body's Requirement, run under the Case row lock: the verdict
 * from the rows, the key over the Case Requirement and each deciding run's input hash, refused
 * when this Actor's entry already holds it, and the Check Actor eligible here alone. The runs it
 * rests on are its hold.
 */
const checkDecide: CommandRunner = {
  name: "decide",
  confirmation: contracts.decide.confirmation,
  async map(ctx, loaded, body) {
    const requirementId = body.requirement_id as string;
    const found = await standing(ctx, {
      project_id: loaded.projectId,
      case_id: loaded.row.id,
      requirement_id: requirementId,
    });
    const v = found && verdict(found);
    if (!v || (await unchangedSinceReturn(ctx, loaded, requirementId, v.held)))
      throw new LeftToPeople();
    const hashes = v.decide.map((r) => [r.check_id, r.input_hash]).sort();
    const key = `check-decide:${loaded.requirementRowIds.get(requirementId)}:${sha256Hex(canonical(hashes))}`;
    const decided = await one(
      ctx.tx,
      sql`SELECT 1 FROM case_history WHERE case_id = ${loaded.row.id} AND actor_id = ${ctx.actor.id} AND idempotency_key = ${key}`,
    );
    if (decided) throw new LeftToPeople();
    const runIds = v.held.map((r) => r.id);
    const spec = requirementSpecOf(loaded.state)(requirementId);
    const { eligibility } = loaded.state;
    return {
      input: {
        command: "decide",
        requirementId,
        decisionId: uuidv7(),
        // With no Outcome that satisfies, the engine refuses it.
        outcome: (spec && checkOutcome(spec)) ?? "",
        evidenceIds: citedBy(loaded.state, v.held),
        checks: v.decide.map((r) => ({ name: r.check_name, confidence: r.confidence as number })),
      },
      state: {
        ...loaded.state,
        eligibility: {
          ...eligibility,
          [requirementId]: [...(eligibility[requirementId] ?? []), ctx.actor.id],
        },
      },
      idempotencyKey: key,
      held: { runIds, counted: v.counted, overrides: [] },
    };
  },
};

/**
 * What the job runs while a Check on the Requirement is at `decide` in force: the Checks in scope
 * of a submit of it that have something to read, and the Check Actor that then decides; else null.
 * Whether the Requirement may be decided now is the engine's to answer, under the lock.
 */
async function toRun(
  ctx: OperationContext,
  p: { project_id: string; case_id: string; requirement_id: string },
) {
  const loaded = await loadCase(ctx, { caseId: p.case_id, projectId: p.project_id });
  const deciding = await decidingRequirementIds(ctx, loaded.definition);
  const checker = await one<ActingActor>(
    ctx.tx,
    sql`SELECT id, kind, display_name AS "displayName" FROM actors WHERE kind = 'check' AND disabled_at IS NULL`,
  );
  if (!deciding.has(p.requirement_id) || !checker) return null;
  const planned = (await planRuns(ctx.tx, p)).filter((x) => x.unavailable !== "input_missing");
  // The Check Actor reads the Case only once a run at `decide` joins it, so with none planned it ends here.
  if (!planned.some((x) => x.attachedTo === "requirement" && x.check.setting === "decide"))
    return null;
  return { planned: planned.map((x) => ({ ...x, moment: "decide" as const })), checker };
}

/**
 * The job (docs/assisted-submission.md, Deciding): the runs stored as the System Actor, retried
 * while the model does not answer, then the decision as the Check Actor. A verdict that leaves it
 * to people, a refusal, and a key already used end it quietly; out of attempts it is audited and
 * raises nothing, since the people the Requirement waits on are already asked. Persist enqueues it
 * by this name, keyed by the entry, since persist may not import a command.
 */
export const decideChecks = defineJobKind({
  name: "decide-checks",
  failure: null,
  quiet: "The people the case waits on are already asked.",
  payload: z.object({
    project_id: z.string(),
    case_id: z.string(),
    requirement_id: z.string(),
    history_id: z.string(),
  }),
  maxAttempts: ATTEMPTS,
  leaseSeconds: 120,
  async perform(job, worker) {
    const { project_id, case_id, requirement_id } = job.payload;
    try {
      const found = await worker.transaction((ctx) => toRun(ctx, job.payload));
      if (!found) return;
      await runPlannedIn(worker.transaction, found.planned, { retry: job.attempts < ATTEMPTS });
      await worker.actingAs(found.checker, (ctx) =>
        runCaseCommand(ctx, checkDecide, {
          projectId: project_id,
          caseId: case_id,
          body: { requirement_id },
        }),
      );
    } catch (error) {
      if (!(error instanceof LeftToPeople) && refusalCode(error) === undefined) throw error;
    }
  },
});

export { verdict };
