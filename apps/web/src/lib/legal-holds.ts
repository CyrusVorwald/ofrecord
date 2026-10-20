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
export function holdScope(hold: Pick<LegalHold, "cases" | "meetings" | "custodians">): string {
  const parts = [
    part(hold.cases, "case", "cases"),
    part(hold.meetings, "meeting", "meetings"),
    part(hold.custodians, "person", "people"),
  ].filter((p): p is string => p !== null);
  if (parts.length < 2) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** A day of a hold, `YYYY-MM-DD`, in words, as the day it names. */
const day = (d: string) => formatDate(`${d}T12:00:00Z`);

/** "1 Mar 2026 to 30 Jun 2026", "From 1 Mar 2026", "Until 30 Jun 2026", or null for any day. */
export function holdDays(hold: Pick<LegalHold, "starts_on" | "ends_on">): string | null {
  const { starts_on: from, ends_on: to } = hold;
  if (from && to) return `${day(from)} to ${day(to)}`;
  if (from) return `From ${day(from)}`;
  if (to) return `Until ${day(to)}`;
  return null;
}

/** Where a hold stands: in force, or released with the day deletion may resume. */
export function holdStanding(hold: Pick<LegalHold, "state" | "deletion_resumes_at">): string {
  if (hold.state === "in_force") return "In force";
  return hold.deletion_resumes_at
    ? `Released. Deletion resumes ${formatDate(hold.deletion_resumes_at)}`
    : "Released";
}
