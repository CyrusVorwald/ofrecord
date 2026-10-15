import { uuidv7 } from "@ofrecord/db/ids";
import { type Fact, historyCommand, run } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { caseUpdated, retitleCases } from "../records/display-name.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { RequirementCatalog } from "./catalog.ts";
import { entryInstant } from "./instant.ts";
import { loadCase } from "./load-state.ts";
import { persistResult } from "./persist.ts";
import { repairProjections } from "./projections.ts";

/**
 * Re-evaluates one Case after its Record's values changed (docs/case-model.md, `reevaluate`), in a
 * job of its own as the System, under the Case's row lock, and titles it by its Record first, ended
 * or not. `changed` holds the changed Attributes, in the order the change named them, with their
 * values before it, as literals; the state carries them and the command brings the values the Case
 * reads now; with none, it re-evaluates as the clock stands, which records the opening of a
 * Requirement whose opening day has come (2). An ended Case, or one that reads none of the changed
 * Attributes, is left alone; a re-evaluation that changes nothing writes nothing, and one the
 * engine refuses fails the job, which is recorded and raised. A change of the Attribute a `partyAttribute` policy reads asks the new Party's people
 * even so, by the repair, which closes the earlier Party's Assignments (2).
 */
export async function reevaluateCase(
  ctx: OperationContext,
  caseId: string,
  changed: readonly [attribute: string, previous: Fact][],
): Promise<void> {
  const loaded = await loadCase(ctx, { caseId, forUpdate: true });
  const retitled = await retitleCases(ctx.tx, loaded.row.record_id, sql`id = ${caseId}`);
  ctx.emit(caseUpdated(retitled, ["title"]));
  const planned = await plan(ctx, loaded, changed);
  if (!planned) return;
  const { result, relevant, now } = planned;
  if (!result.changed) {
    if (asksPartyOf(loaded, relevant)) await repairProjections(ctx, scopeOf(ctx), caseId);
    return;
  }
  await persistResult({
    ctx,
    loaded,
    result,
    historyId: uuidv7(),
    processVersionId: loaded.row.process_version_id,
    command: historyCommand("reevaluate"),
    now,
  });
}

type Loaded = Awaited<ReturnType<typeof loadCase>>;

/** The engine's re-evaluation of a loaded Case, or null when there is none to make. */
async function plan(
  ctx: OperationContext,
  loaded: Loaded,
  changed: readonly [attribute: string, previous: Fact][],
) {
  if (loaded.row.final_state !== null) return null;
  const previous = Object.fromEntries(changed);
  const relevant = changed.map(([s]) => s).filter((s) => s in loaded.state.facts);
  if (changed.length > 0 && relevant.length === 0) return null;
  const now = await entryInstant(ctx.tx, loaded.row.id, ctx.clock.now());
  const before = {
    ...loaded.state,
    facts: {
      ...loaded.state.facts,
      ...Object.fromEntries(relevant.map((s) => [s, previous[s] ?? null])),
    },
  };
  const result = run(
    before,
    { command: "reevaluate", facts: loaded.state.facts, changedAttributes: relevant },
    { id: ctx.actor.id, kind: "system", permissions: [] },
    now,
  );
  if (!result.ok) throw new Error(`The re-evaluation was refused: ${result.refusal.message}`);
  return { result, relevant, now };
}

/** Whether a changed Attribute is one a Party assignment reads, which asks the new Party's people. */
const asksPartyOf = (loaded: Loaded, relevant: readonly string[]) =>
  RequirementCatalog.of(loaded.definition, loaded.state.changes)
    .all()
    .flatMap((r) => [r.assignment, ...(r.escalation ? [r.escalation.to] : [])])
    .some((p) => "partyAttribute" in p && relevant.includes(p.partyAttribute));

/**
 * What a queued re-evaluation would do, run by the engine and written nowhere (wave 5 static review
 * A3 and A4): whether it supersedes a Decision or sends one back for reconfirmation, which no undo
 * brings back, and whether it asks a Party's people, who may be outside the Organization. Read as
 * the caller's transaction reads, by the gateway's rehearsal before it rolls back.
 */
export async function previewReevaluation(
  ctx: OperationContext,
  caseId: string,
  changed: readonly [attribute: string, previous: Fact][],
): Promise<{ undoes: boolean; asksParty: boolean }> {
  const loaded = await loadCase(ctx, { caseId });
  const planned = await plan(ctx, loaded, changed);
  if (!planned) return { undoes: false, asksParty: false };
  const { result, relevant } = planned;
  const reconfirming = (e: typeof result.after) =>
    e.requirements.filter((r) => r.status === "needs_reconfirmation").length;
  return {
    undoes:
      result.changed &&
      (result.supersededDecisionIds.length > 0 ||
        reconfirming(result.after) > reconfirming(result.before)),
    asksParty: asksPartyOf(loaded, relevant),
  };
}
