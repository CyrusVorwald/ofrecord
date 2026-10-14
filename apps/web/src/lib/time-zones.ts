import { browserTimeZone, timeZones } from "./notifications";

/**
 * Time zones as a person picks one, as Linear's and Google Calendar's pickers show them: a friendly
 * name with the city and the offset now, "Eastern Time (New York), UTC−4", the IANA id as secondary
 * text and as the value, the browser's zone and the common ones first, and every zone found by
 * typing any of those.
 */
export interface ZoneOption {
  value: string;
  label: string;
  /** Lowercase, everything typing may match: the label, the id, and the id's words. */
  search: string;
}

export interface ZoneGroup {
  group: string;
  items: ZoneOption[];
}

/** The zones most organizations here keep, after the browser's own: the US's, then UTC and London. */
export const COMMON_ZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Phoenix",
  "America/Los_Angeles",
  "America/Anchorage",
  "Pacific/Honolulu",
  "America/Puerto_Rico",
  "Europe/London",
  "UTC",
];

/** One part of how `zone` names itself at `at`, as Intl writes it; undefined where it cannot. */
function namePart(zone: string, style: "longGeneric" | "shortOffset", at: Date) {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: style })
      .formatToParts(at)
      .find((p) => p.type === "timeZoneName")?.value;
  } catch {
    return undefined;
  }
}

/** "GMT-4" as "UTC−4", "GMT+5:30" as "UTC+5:30", and "GMT" as "UTC". */
const offsetText = (gmt: string | undefined) =>
  gmt ? gmt.replace(/^GMT/, "UTC").replace("-", "−") : "UTC";

/** The zone as a person reads it: "Eastern Time (New York), UTC−4"; its city alone where Intl has no name. */
export function zoneLabel(zone: string, at = new Date()): string {
  const offset = offsetText(namePart(zone, "shortOffset", at));
  if (zone === "UTC") return `Coordinated Universal Time, ${offset}`;
  const city = (zone.split("/").at(-1) ?? zone).replaceAll("_", " ");
  const generic = namePart(zone, "longGeneric", at);
  const named =
    generic && !/^GMT/.test(generic) && generic !== city ? `${generic} (${city})` : city;
  return `${named}, ${offset}`;
}

const optionOf = (zone: string, at: Date): ZoneOption => {
  const label = zoneLabel(zone, at);
  return {
    value: zone,
    label,
    search: `${label} ${zone} ${zone.replaceAll(/[/_]/g, " ")}`.toLowerCase(),
  };
};

/**
 * The zones to choose from: Suggested, the browser's zone, `current`, and the common ones, then
 * every other zone the browser knows, each once.
 */
export function zoneGroups(
  current: string | null,
  device = browserTimeZone(),
  at = new Date(),
): ZoneGroup[] {
  const all = timeZones(current);
  const suggested = [
    ...new Set([device, current, ...COMMON_ZONES].filter((z): z is string => !!z)),
  ].filter((z) => z === "UTC" || all.includes(z) || z === current);
  const rest = all.filter((z) => !suggested.includes(z));
  return [
    { group: "Suggested", items: suggested.map((z) => optionOf(z, at)) },
    { group: "All time zones", items: rest.map((z) => optionOf(z, at)) },
  ];
}

/** Whether `option` is one typing `query` finds: every word typed is in it. */
export const zoneMatches = (option: ZoneOption, query: string) =>
  query
    .toLowerCase()
    .replace("−", "-")
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => option.search.replace("−", "-").includes(word));
