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

/**
 * What an export holds, as its row names it: an audit log by its filters in words, the kind by its
 * name, the person by theirs, and the window by its first day, so two exports read apart.
 */
export function exportTitle(
  e: Pick<ExportRow, "kind" | "filters">,
  nameOf: (id: string) => string | null = () => null,
): string {
  if (e.kind === "organization") return "Everything the organization holds";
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

/** How many of what an export holds, in words: "2 cases in 1 audit package, 4 members". */
export function exportCounts(e: ExportRow): string | undefined {
  const c = e.counts;
  if (e.kind === "audit_log") return c.events === undefined ? undefined : many(c.events, "event");
  if (c.cases === undefined) return undefined;
  return `${many(c.cases, "case")} in ${many(c.packages ?? 0, "audit package")}, ${many(c.members ?? 0, "member")}, ${many(c.audit_events ?? 0, "audit event")}`;
}
