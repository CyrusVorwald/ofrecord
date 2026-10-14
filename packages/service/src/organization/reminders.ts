import { DEFAULT_REMINDERS, type Reminders } from "@ofrecord/engine";
import type { ProcessDefinition } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { one, type Tx } from "../session/index.ts";

/** Reminders with their cap, as they are in force for an Assignment. */
export type RemindersInForce = Reminders & { max: number };

/** The reminders as the API shows them (docs/api-surface.md, Organization). */
export interface RemindersShown {
  first_after_days: number;
  every_days: number;
  warn_before_days: number;
  max: number;
}

export const remindersShown = (r: RemindersInForce): RemindersShown => ({
  first_after_days: r.firstAfterDays,
  every_days: r.everyDays,
  warn_before_days: r.warnBeforeDays,
  max: r.max,
});

const remindersOf = (r: RemindersShown): RemindersInForce => ({
  firstAfterDays: r.first_after_days,
  everyDays: r.every_days,
  warnBeforeDays: r.warn_before_days,
  max: r.max,
});

/**
 * An Organization's default reminders (docs/process-definition.md, Reminders), by its id or a
 * Project's; undefined while it sets none and the deployment's apply.
 */
export async function reminderDefaultOf(
  tx: Tx,
  of: { organizationId: string } | { projectId: string },
): Promise<RemindersInForce | undefined> {
  const organization =
    "organizationId" in of
      ? sql`${of.organizationId}::uuid`
      : sql`(SELECT organization_id FROM projects WHERE id = ${of.projectId})`;
  const found = await one<{
    first_after_days: number | null;
    every_days: number | null;
    warn_before_days: number | null;
    max: number | null;
  }>(
    tx,
    sql`SELECT reminder_first_after_days AS first_after_days, reminder_every_days AS every_days,
               reminder_warn_before_days AS warn_before_days, reminder_max AS max
          FROM organization_settings WHERE organization_id = ${organization}`,
  );
  if (!found || found.first_after_days === null) return undefined;
  return remindersOf(found as RemindersShown);
}

/** The reminders in force for a Process: its own, else the Organization's, else the deployment's. */
export const remindersInForce = (
  definition: ProcessDefinition,
  organization: RemindersInForce | undefined,
): RemindersInForce => {
  const own = definition.reminders;
  if (own) return { ...own, max: own.max ?? DEFAULT_REMINDERS.max };
  return organization ?? DEFAULT_REMINDERS;
};
