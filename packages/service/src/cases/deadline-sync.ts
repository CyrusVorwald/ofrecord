import { uuidv7 } from "@ofrecord/db/ids";
import { historyCommand, run, type WorkingCalendar } from "@ofrecord/engine";
import type { OperationContext } from "../registry/definition.ts";
import { entryInstant } from "./instant.ts";
import { loadCase } from "./load-state.ts";
import { persistResult } from "./persist.ts";

/**
 * Moves one open Case onto `calendar` (null for UTC, every day) and counts its deadlines again in
 * it (docs/process-definition.md, Deadlines), as the System, under the Case's row lock: a
 * `reevaluate` entry records the calendar before and after and each open deadline that moved, in a
 * sentence the engine words, so a read as of an earlier instant still counts in the calendar in
 * force then. An open Assignment's deadline moves with its Requirement's. Answers how many open
 * deadlines moved; a Case already on the calendar, or ended, writes nothing.
 */
export async function recountOnCalendar(
  ctx: OperationContext,
  caseId: string,
  calendar: WorkingCalendar | null,
  options: { dryRun?: boolean } = {},
): Promise<number> {
  const loaded = await loadCase(ctx, { caseId, forUpdate: !options.dryRun });
  if (loaded.row.final_state) return 0;
  const now = await entryInstant(ctx.tx, caseId, ctx.clock.now());
  const result = run(
    loaded.state,
    { command: "reevaluate", facts: loaded.state.facts, changedAttributes: [], calendar },
    { id: ctx.actor.id, kind: "system", permissions: [] },
    now,
  );
  if (!result.ok) throw new Error(`The recount was refused: ${result.refusal.message}`);
  if (!result.changed) return 0;
  // A dry run counts what a recount would move and writes nothing.
  if (!options.dryRun)
    await persistResult({
      ctx,
      loaded,
      result,
      historyId: uuidv7(),
      processVersionId: loaded.row.process_version_id,
      command: historyCommand("reevaluate"),
      now,
    });
  // Each open deadline that moved; an Assignment keeps the deadline as asked then (rows.ts).
  return (result.entry.detail.deadlines ?? []).filter((d) => d.was).length;
}
