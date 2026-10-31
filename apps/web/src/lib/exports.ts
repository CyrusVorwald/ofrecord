import { auditKindNames } from "./audit-log";
import { formatDate } from "./format";
import type { ExportRow } from "./tables";

/** A file's size as a person reads it: "820 bytes", "14 KB", "4.2 MB". */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** Each kind of export as a row about one is titled: the Inbox's (second review S3). */
export const exportKindNames: Record<ExportRow["kind"], string> = {
  organization: "Organization export",
  audit_log: "Audit log export",
  case_list: "Case list export",
  record_list: "Records export",
};

/** A list export's noun as it kept it: "case", or the object's, as "party" and "parties". */
const nounOf = (e: Pick<ExportRow, "kind" | "filters">) => {
  const noun = e.filters.noun as { one?: unknown; many?: unknown } | undefined;
  return typeof noun?.one === "string" && typeof noun.many === "string"
    ? { one: noun.one, many: noun.many }
    : e.kind === "case_list"
      ? { one: "case", many: "cases" }
      : { one: "record", many: "records" };
};

/** A list's export by its list: "Case list: Overdue", "Parties: Active vendors" (second review S2). */
function listTitle(e: Pick<ExportRow, "kind" | "filters">) {
  const f = e.filters;
  const list = typeof f.list_name === "string" ? f.list_name : null;
  if (e.kind === "case_list") return list && list !== "Cases" ? `Case list: ${list}` : "Case list";
  const plural = typeof f.object_plural === "string" ? f.object_plural : "Records";
  return list && list !== plural ? `${plural}: ${list}` : plural;
}

/**
 * What an export holds, as its row names it: a list by its name, an audit log by its filters in
 * words, the kind by its name, the person by theirs, and the window by its first day, so two
 * exports read apart.
 */
export function exportTitle(
  e: Pick<ExportRow, "kind" | "filters">,
  nameOf: (id: string) => string | null = () => null,
): string {
  if (e.kind === "organization") return "Everything the organization holds";
  if (e.kind === "case_list" || e.kind === "record_list") return listTitle(e);
  const f = e.filters;
  const parts = [
    typeof f.kind === "string" ? (auditKindNames[f.kind] ?? f.kind) : null,
    typeof f.actor_id === "string" ? `by ${nameOf(f.actor_id) ?? "someone"}` : null,
    typeof f.q === "string" ? `"${f.q}"` : null,
    f.own === true ? "acts on their own item" : null,
    typeof f.from === "string" ? `from ${formatDate(f.from)}` : null,
  ].filter(Boolean);
  return parts.length ? `Audit log: ${parts.join(", ")}` : "Audit log";
}

/** Where an export stands, in one line. */
export function exportStanding(e: ExportRow): string {
  switch (e.status) {
    case "queued":
    case "building":
      return "Being built. You are emailed when it is ready.";
    case "ready":
      return `Ready, ${sizeText(e.size_bytes ?? 0)}. Available until ${formatDate(e.expires_at ?? e.created_at)}.`;
    case "failed":
      return e.failure_reason ?? "It could not be built.";
    case "expired":
      return `Expired on ${formatDate(e.expires_at ?? e.created_at)}. Its file was removed.`;
  }
}

const many = (n: number, one: string) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : `${one}s`}`;

/**
 * A list's export as its toast and page say it: "Overdue, 12,340 cases" (second review N8); and
 * where the list changed between the request and the build, the count asked for too, "Overdue,
 * 12,355 cases, 12,340 when you asked" (re-check R3-S2).
 */
export function exportSaid(e: Pick<ExportRow, "kind" | "filters" | "counts">): string {
  // A list by its own name; an export of another kind by its kind's (final review I6).
  const list =
    typeof e.filters.list_name === "string"
      ? e.filters.list_name
      : e.kind === "case_list" || e.kind === "record_list"
        ? "Your list"
        : exportKindNames[e.kind];
  const counts = exportCounts(e);
  const held = e.counts.cases ?? e.counts.records;
  const asked = typeof e.filters.requested === "number" ? e.filters.requested : undefined;
  const when =
    asked !== undefined && held !== undefined && asked !== held
      ? `, ${asked.toLocaleString("en-US")} when you asked`
      : "";
  return counts ? `${list}, ${counts}${when}` : list;
}

/** When a ready list export's rows were read, which is when it was made ready (re-check R3-S2). */
export const exportReadAt = (e: Pick<ExportRow, "kind" | "ready_at">): string | null =>
  (e.kind === "case_list" || e.kind === "record_list") && e.ready_at ? e.ready_at : null;

/**
 * How many of what an export holds, in words: "2 cases in 1 audit package, 4 members"; a list's
 * rows in its own noun, "12,340 cases" or "8,000 parties".
 */
export function exportCounts(
  e: Pick<ExportRow, "kind" | "filters" | "counts">,
): string | undefined {
  const c = e.counts;
  if (e.kind === "case_list" || e.kind === "record_list") {
    const n = c.cases ?? c.records;
    if (n === undefined) return undefined;
    const noun = nounOf(e);
    return `${n.toLocaleString("en-US")} ${n === 1 ? noun.one : noun.many}`;
  }
  if (e.kind === "audit_log") return c.events === undefined ? undefined : many(c.events, "event");
  if (c.cases === undefined) return undefined;
  return `${many(c.cases, "case")} in ${many(c.packages ?? 0, "audit package")}, ${many(c.members ?? 0, "member")}, ${many(c.audit_events ?? 0, "audit event")}`;
}
