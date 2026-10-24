import type { LegalHold } from "@ofrecord/schemas";
import { formatDate } from "./format";

// Legal holds as the Holds page says them (docs/client-architecture.md, Legal holds).

/** "Legal hold" or "Records request". */
export const holdKindLabels: Record<LegalHold["kind"], string> = {
  litigation: "Legal hold",
  records_request: "Records request",
};

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The first named, or how many, of one part of a hold's scope. */
function part(named: LegalHold["cases"], one: string, many: string): string | null {
  const [first] = named;
  if (!first) return null;
  return named.length === 1 && first.readable ? first.label : counted(named.length, one, many);
}

/** "Case 35 and 2 people": what a hold names, each part by its one name or how many. */
export function holdScope(
  hold: Pick<LegalHold, "whole_organization" | "cases" | "meetings" | "custodians"> &
    Partial<Pick<LegalHold, "search_terms">>,
): string {
  const words = hold.search_terms ? `with the words ${hold.search_terms}` : null;
  const where = scopeOf(hold);
  if (!words) return where;
  // Words alone hold wherever they are written (a standing query).
  return where ? `${where}, ${words}` : `Anything ${words}`;
}

function scopeOf(
  hold: Pick<LegalHold, "whole_organization" | "cases" | "meetings" | "custodians">,
) {
  if (hold.whole_organization) return "The whole organization";
  const parts = [
    part(hold.cases, "case", "cases"),
    part(hold.meetings, "meeting", "meetings"),
    part(hold.custodians, "person", "people"),
  ].filter((p): p is string => p !== null);
  if (parts.length < 2) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** A day of a hold, `YYYY-MM-DD`, in words, as the day it names. */
/** A day as itself, whatever the reader's zone (`formatDate` reads `YYYY-MM-DD` as a day). */
const day = (d: string) => formatDate(d);

/** "1 Mar 2026 to 30 Jun 2026", "From 1 Mar 2026", "Until 30 Jun 2026", or null for any day. */
export function holdDays(hold: Pick<LegalHold, "starts_on" | "ends_on">): string | null {
  const { starts_on: from, ends_on: to } = hold;
  if (from && to) return `${day(from)} to ${day(to)}`;
  if (from) return `From ${day(from)}`;
  if (to) return `Until ${day(to)}`;
  return null;
}

/** Whether a released hold still protects what it covered, so its protection can be ended early. */
export const stillProtects = (
  hold: Pick<LegalHold, "state" | "protection_ended_at" | "deletion_resumes_at">,
  now: Date = new Date(),
) =>
  hold.state === "released" &&
  hold.protection_ended_at === null &&
  hold.deletion_resumes_at !== null &&
  Date.parse(hold.deletion_resumes_at) > now.getTime();

/** Where a hold stands: in force, or released with the day deletion may resume or did. */
export function holdStanding(
  hold: Pick<LegalHold, "state" | "protection_ended_at" | "deletion_resumes_at">,
): string {
  if (hold.state === "in_force") return "In force";
  if (hold.protection_ended_at)
    return `Released. Protection ended ${formatDate(hold.protection_ended_at)}`;
  return hold.deletion_resumes_at
    ? `Released. Deletion resumes ${formatDate(hold.deletion_resumes_at)}`
    : "Released";
}
