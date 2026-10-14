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
  if (loaded.row.final_state !== null) return;
  const previous = Object.fromEntries(changed);
  const relevant = changed.map(([s]) => s).filter((s) => s in loaded.state.facts);
  if (changed.length > 0 && relevant.length === 0) return;
  const now = await entryInstant(ctx.tx, caseId, ctx.clock.now());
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
  if (!result.changed) {
    const asksParty = RequirementCatalog.of(loaded.definition, loaded.state.changes)
      .all()
      .flatMap((r) => [r.assignment, ...(r.escalation ? [r.escalation.to] : [])])
      .some((p) => "partyAttribute" in p && relevant.includes(p.partyAttribute));
    if (asksParty) await repairProjections(ctx, scopeOf(ctx), caseId);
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
