import type { HolidaySet } from "./lists.ts";

/**
 * The time zones of the United States, by their IANA names (the tz database's `zone1970.tab` and
 * its aliases), and of the territories that observe the federal holidays (Puerto Rico, the US
 * Virgin Islands, Guam, the Northern Mariana Islands, American Samoa; review N8), whose
 * organizations count deadlines around US federal holidays. The migration that gave every
 * organization its calendar holds the same list in SQL (`0139_p2_settings.sql`).
 */
const usZonePrefixes = ["America/Indiana/", "America/Kentucky/", "America/North_Dakota/", "US/"];
const usZones = new Set([
  "America/New_York",
  "America/Detroit",
  "America/Chicago",
  "America/Menominee",
  "America/Denver",
  "America/Boise",
  "America/Phoenix",
  "America/Los_Angeles",
  "America/Anchorage",
  "America/Juneau",
  "America/Sitka",
  "America/Metlakatla",
  "America/Yakutat",
  "America/Nome",
  "America/Adak",
  "America/Fort_Wayne",
  "America/Indianapolis",
  "America/Louisville",
  "America/Puerto_Rico",
  "America/St_Thomas",
  "Pacific/Guam",
  "Pacific/Saipan",
  "Pacific/Pago_Pago",
  "Pacific/Honolulu",
  "America/Shiprock",
  "Navajo",
]);

/** Whether a time zone is one of the United States'. */
export const isUsZone = (zone: string): boolean =>
  usZones.has(zone) || usZonePrefixes.some((p) => zone.startsWith(p));

/** The holidays a zone's organizations skip by default: US federal in a US zone, else none we hold. */
export const holidaysForZone = (zone: string): HolidaySet =>
  isUsZone(zone) ? "us_federal" : "none";

/** A working calendar as an organization is made with one (owner, 22 October). */
export interface DefaultCalendar {
  time_zone: string;
  working_days: number[];
  holidays: HolidaySet;
  closed_days: string[];
}

/**
 * The working calendar an organization is made with (owner, 22 October), as Linear and Slack set a
 * workspace's time zone when it is made: its creator's time zone, Monday to Friday, and the
 * holidays of the zone's country where OfRecord holds a set. Never a state to confirm.
 */
export const defaultCalendar = (zone: string): DefaultCalendar => ({
  time_zone: zone,
  working_days: [1, 2, 3, 4, 5],
  holidays: holidaysForZone(zone),
  closed_days: [],
});
