import type { WorkingCalendar } from "@ofrecord/engine";
import type { HolidaySet } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { one, type Tx } from "../session/index.ts";
import { reportedZone } from "../zones.ts";

/** The working calendar as the API shows it (docs/api-surface.md, Organization). */
export interface CalendarShown {
  time_zone: string;
  working_days: number[];
  holidays: HolidaySet;
  /** The Organization's own closed days, sorted dates. */
  closed_days: string[];
}

/**
 * An Organization's working calendar, or that of a Project's Organization (docs/process-definition.md,
 * Deadlines), set when it was made (owner, 22 October); undefined only for an Organization not found.
 */
export async function calendarOf(
  tx: Tx,
  of: { organizationId: string } | { projectId: string },
): Promise<WorkingCalendar | undefined> {
  const organization =
    "organizationId" in of
      ? sql`${of.organizationId}::uuid`
      : sql`(SELECT organization_id FROM projects WHERE id = ${of.projectId})`;
  const found = await one<{
    calendar_time_zone: string | null;
    calendar_working_days: number[] | null;
    calendar_holidays: HolidaySet | null;
    closed_days: string[];
  }>(
    tx,
    sql`SELECT calendar_time_zone, calendar_working_days, calendar_holidays, calendar_closed_days::text[] AS closed_days
          FROM organization_settings WHERE organization_id = ${organization}`,
  );
  if (!found?.calendar_time_zone || !found.calendar_working_days || !found.calendar_holidays)
    return undefined;
  return {
    timeZone: reportedZone(
      found.calendar_time_zone,
      "calendar.zone_unknown",
      "This runtime does not know the working calendar's time zone, so its days are counted in UTC.",
    ),
    workingDays: found.calendar_working_days,
    holidays: found.calendar_holidays,
    ...(found.closed_days.length ? { closedDays: found.closed_days } : {}),
  };
}

/**
 * The Organization's calendar as a case keeps it (`cases.calendar`, the engine's shape), read in
 * the statement that writes it; null while it has none. `closedDays` is there only when it has
 * some, so a calendar without is the same jsonb it was before closed days were kept.
 */
export const calendarJson = (organizationId: string) =>
  sql`(SELECT jsonb_build_object('timeZone', calendar_time_zone, 'workingDays', to_jsonb(calendar_working_days), 'holidays', calendar_holidays)
              || CASE WHEN cardinality(calendar_closed_days) > 0
                      THEN jsonb_build_object('closedDays', to_jsonb(calendar_closed_days::text[])) ELSE '{}'::jsonb END
         FROM organization_settings WHERE organization_id = ${organizationId} AND calendar_time_zone IS NOT NULL)`;

export const calendarShown = (c: WorkingCalendar | undefined): CalendarShown | null =>
  c
    ? {
        time_zone: c.timeZone,
        working_days: c.workingDays,
        holidays: c.holidays,
        closed_days: c.closedDays ?? [],
      }
    : null;
