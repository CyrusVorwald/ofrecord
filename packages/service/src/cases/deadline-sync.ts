import type { WorkingCalendar } from "@ofrecord/engine";
import type { OperationContext } from "../registry/definition.ts";
import { loadCase, type OrganizationNames } from "./load-state.ts";
import { reevaluateAsSystem } from "./reevaluate.ts";

/**
 * Moves one open Case onto `calendar` (null for UTC, every day) and counts its deadlines again in
 * it (docs/process-definition.md, Deadlines), as the System, under the Case's row lock: a
 * `reevaluate` entry records the calendar before and after and each open deadline that moved, in a
 * sentence the engine words, so a read as of an earlier instant still counts in the calendar in
 * force then. An open Assignment's deadline moves with its Requirement's. Answers how many open
 * deadlines moved; a Case already on the calendar, or ended, writes nothing. A loop over many Cases
 * reads the Organization's names once and passes them as `names`.
 */
export async function recountOnCalendar(
  ctx: OperationContext,
  caseId: string,
  calendar: WorkingCalendar | null,
  options: { dryRun?: boolean; names?: OrganizationNames } = {},
): Promise<number> {
  const { names } = options;
  const loaded = await loadCase(ctx, {
    caseId,
    forUpdate: !options.dryRun,
    ...(names && { names }),
  });
  // A dry run counts what a recount would move and writes nothing.
  const result = await reevaluateAsSystem(ctx, loaded, { calendar }, options);
  if (!result?.changed) return 0;
  // Each open deadline that moved; an Assignment keeps the deadline as asked then (rows.ts).
  return (result.entry.detail.deadlines ?? []).filter((d) => d.was).length;
}
