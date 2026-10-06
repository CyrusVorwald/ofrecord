import { uuidv7 } from "@ofrecord/db/ids";
import { type Fact, historyCommand, run } from "@ofrecord/engine";
import type { OperationContext } from "../registry/definition.ts";
import { entryInstant } from "./instant.ts";
import { loadCase } from "./load-state.ts";
import { persistResult } from "./persist.ts";

/**
 * Re-evaluates one Case after its Record's values changed (docs/case-model.md, `reevaluate`), in a
 * job of its own as the System, under the Case's row lock. `changed` holds the changed Attributes,
 * in the order the change named them, with their values before it, as literals; the state carries them and the command brings the values
 * the Case reads now. An ended Case, or one that reads none of them, is left alone; a re-evaluation
 * that changes nothing writes nothing, and one the engine refuses fails the job, which is recorded
 * and raised.
 */
export async function reevaluateCase(
  ctx: OperationContext,
  caseId: string,
  changed: readonly [attribute: string, previous: Fact][],
): Promise<void> {
  const loaded = await loadCase(ctx.tx, { caseId, forUpdate: true });
  if (loaded.row.final_state !== null) return;
  const previous = Object.fromEntries(changed);
  const relevant = changed.map(([s]) => s).filter((s) => s in loaded.state.facts);
  if (relevant.length === 0) return;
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
  if (!result.changed) return;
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
