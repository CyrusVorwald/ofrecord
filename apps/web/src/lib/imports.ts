import { queryOptions } from "@tanstack/react-query";
import { apiFetch, type Output } from "./api";
import { defineCollection } from "./collections";
import { formatDateTime } from "./format";
import { keys } from "./keys";

/** An import of a spreadsheet into an Object's records, as `get-import` answers it (wave 7, OR-7). */
export type ImportJob = Output<"get-import">;
type Names = { one: string; many: string };

/** One import, read again after each write to it. */
export const importOptions = (id: string) =>
  queryOptions({
    queryKey: keys.lists("imports", { import_id: id }),
    queryFn: ({ signal }) => apiFetch("get-import", { import_id: id }, { signal }),
  });

/** An object's imports, newest first, page by page (records-lists RL-6). */
export const importList = defineCollection("imports", "list-imports");
export type ImportSummary = Output<"list-imports">["items"][number];

/**
 * An Undo that changes more than this many records asks first, with what it does (interaction
 * standard FB-4: a confirmation is for an act that changes more than 15 items).
 */
const UNDO_ASKS_OVER = 15;
export const undoAsks = (counts: ImportJob["counts"] | null) =>
  !!counts && counts.create + counts.update > UNDO_ASKS_OVER;

/**
 * What an Undo does, as its confirmation says it: "The 18 parties it created are archived, and
 * the values it changed on 2 parties are put back. Records someone changed since are kept."
 */
export function undoConsequence({ create, update }: ImportJob["counts"], names: Names) {
  const parts = [
    create && `The ${countOf(create, names)} it created ${create === 1 ? "is" : "are"} archived`,
    update && `the values it changed on ${countOf(update, names)} are put back`,
  ].filter(Boolean);
  const said = parts.join(", and ");
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}. Any ${names.many.toLowerCase()} someone changed since are kept.`;
}

/** An import as its list says it: "Imported 3 parties · 1 skipped", "Undone", "Not imported, 3 rows". */
export function importSummary(item: ImportSummary, names: Names) {
  if (item.status === "draft")
    return `Not imported · ${n(item.row_count)} ${item.row_count === 1 ? "row" : "rows"}`;
  if (item.status === "undone") return "Undone";
  const counts = item.counts ?? { create: 0, update: 0, skip: 0 };
  const skipped = counts.skip ? ` · ${n(counts.skip)} skipped` : "";
  return `Imported ${countOf(counts.create + counts.update, names)}${skipped}`;
}

const n = (count: number) => count.toLocaleString("en-GB");
/** "1 vendor", "196 vendors": a count with the object's name, lowercase as the glossary writes it. */
export const countOf = (count: number, { one, many }: Names) =>
  `${n(count)} ${(count === 1 ? one : many).toLowerCase()}`;

/**
 * What the plan will do, as Attio's preview counts it: "196 vendors will be created · 3 will be
 * updated · 1 will be skipped", each part only where it counts something, nothing said as "0".
 */
export function planSentence({ create, update, skip }: ImportJob["counts"], names: Names) {
  const first = create || (!update && !skip) ? "create" : update ? "update" : "skip";
  const parts: string[] = [];
  const say = (count: number, what: string, kind: string) => {
    if (count || kind === first)
      parts.push(kind === first ? `${countOf(count, names)} ${what}` : `${n(count)} ${what}`);
  };
  say(create, "will be created", "create");
  say(update, "will be updated", "update");
  say(skip, "will be skipped", "skip");
  return parts.join(" · ");
}

/** What the import did, in the past: "196 created · 3 updated · 1 skipped". */
export const doneSentence = ({ create, update, skip }: ImportJob["counts"]) =>
  [
    [create, "created"],
    [update, "updated"],
    [skip, "skipped"],
  ]
    .filter(([count]) => count)
    .map(([count, what]) => `${n(count as number)} ${what}`)
    .join(" · ");

/** How rows find the records they update, or that every row makes a new one. */
export function matchSentence(job: ImportJob, names: Names) {
  const match = job.attributes.find((a) => a.slug === job.match_attribute);
  const many = names.many.toLowerCase();
  if (match) return `A row updates the ${names.one.toLowerCase()} with the same ${match.name}.`;
  const unique = job.attributes.filter((a) => a.is_unique);
  return unique.length
    ? `Every row makes a new ${names.one.toLowerCase()}. Choose a column for ${unique.map((a) => a.name).join(" or ")} to update ${many} that have it.`
    : `Every row makes a new ${names.one.toLowerCase()}.`;
}

/** The button that applies the plan: "Import 196 vendors", counting the rows that write. */
export const applyLabel = (counts: ImportJob["counts"], names: Names) =>
  `Import ${countOf(counts.create + counts.update, names)}`;

/** "You can undo it until 23 October 2026, 14:32 EDT.", in the reader's zone. */
export const undoUntilSentence = (job: ImportJob) =>
  job.undo_until ? `You can undo it until ${formatDateTime(job.undo_until)}.` : null;

/** Whether an applied import may still be undone at `now`. */
export const mayUndo = (job: Pick<ImportJob, "status" | "undo_until">, now: Date) =>
  job.status === "applied" && !!job.undo_until && new Date(job.undo_until) > now;

/**
 * The required attributes no column fills, as a sentence, while any row would create a record:
 * "Choose a column for Name. Every new vendor needs one." Null when none is missing.
 */
export function missingRequired(job: ImportJob, names: Names): string | null {
  // A part of an address, `site.city`, fills its attribute (records-lists 6.6).
  const filled = new Set(job.columns.map((c) => c.attribute?.split(".")[0]));
  const missing = job.attributes.filter((a) => a.is_required && !filled.has(a.slug));
  if (missing.length === 0) return null;
  const list = new Intl.ListFormat("en", { type: "disjunction" }).format(
    missing.map((a) => a.name),
  );
  return `Choose a column for ${list}. Every new ${names.one.toLowerCase()} needs ${missing.length === 1 ? "one" : "each"}.`;
}

/**
 * A spreadsheet's bytes as text, in the encoding they were saved in (review S6): UTF-16 by its byte
 * order mark, UTF-8 when the bytes are valid UTF-8, else Windows-1252, as Excel on Windows saves
 * "CSV (Comma delimited)", so "Café" is never imported as "Caf\uFFFD".
 */
export function decodeSpreadsheet(bytes: ArrayBuffer): string {
  const head = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  if (head[0] === 0xff && head[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (head[0] === 0xfe && head[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}
