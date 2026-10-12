import type { WorkingCalendar } from "@ofrecord/engine";
import type { HolidaySet } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { one, type Tx } from "../session/index.ts";

/** The working calendar as the API shows it (docs/api-surface.md, Organization). */
export interface CalendarShown {
  time_zone: string;
  working_days: number[];
  holidays: HolidaySet;
}

/**
 * An Organization's working calendar, or that of a Project's Organization (docs/process-definition.md,
 * Deadlines); undefined until one is confirmed, when deadlines count in UTC, every day a working day.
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
  }>(
    tx,
    sql`SELECT calendar_time_zone, calendar_working_days, calendar_holidays FROM organization_settings WHERE organization_id = ${organization}`,
  );
  if (!found?.calendar_time_zone || !found.calendar_working_days || !found.calendar_holidays)
    return undefined;
  return {
    timeZone: found.calendar_time_zone,
    workingDays: found.calendar_working_days,
    holidays: found.calendar_holidays,
  };
}

/**
 * The Organization's calendar as a case keeps it (`cases.calendar`, the engine's shape), read in
 * the statement that writes it; null while it has none.
 */
export const calendarJson = (organizationId: string) =>
  sql`(SELECT jsonb_build_object('timeZone', calendar_time_zone, 'workingDays', to_jsonb(calendar_working_days), 'holidays', calendar_holidays)
         FROM organization_settings WHERE organization_id = ${organizationId} AND calendar_time_zone IS NOT NULL)`;

export const calendarShown = (c: WorkingCalendar | undefined): CalendarShown | null =>
  c ? { time_zone: c.timeZone, working_days: c.workingDays, holidays: c.holidays } : null;
