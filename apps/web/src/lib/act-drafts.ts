import { draftReasonSentences } from "@ofrecord/schemas/lists";
import { queryOptions } from "@tanstack/react-query";
import { apiFetch, type Output } from "./api";
import { keys } from "./keys";

// A Draft the assistant or an outside client prepared for the reader (ADR 0013, section 4;
// docs/client-architecture.md, Drafts): its reads, and the pure rules its page follows, the label,
// the staleness line, the send button's words, and who wrote which part of each text.

export type DraftDetail = Output<"get-draft">;
export type DraftSummary = Output<"list-drafts">["items"][number];
type Span = DraftDetail["provenance"][number]["spans"][number];
export type Provenance = DraftDetail["provenance"][number];

/** The reader's open Drafts, newest first: My work's Drafts and the palette's Needs attention. */
export const openDrafts = queryOptions({
  queryKey: keys.lists("drafts", { status: "open" }),
  queryFn: ({ signal }) => apiFetch("list-drafts", {}, { signal }),
});

export const draftOptions = (id: string) =>
  queryOptions({
    queryKey: keys.draft(id),
    queryFn: ({ signal }) => apiFetch("get-draft", { draft_id: id }, { signal }),
  });

/** Where the label names the drafter: "Drafted in Claude", or "Drafted by the assistant". */
const draftedBy = (by: string) =>
  by === "the assistant" ? `Drafted by ${by}` : `Drafted in ${by}`;

/**
 * The label a Draft carries until it is sent, in words, never by colour alone (DECISIONS.md, the
 * labels): who drafted it, and once the reader changed anything, that they did.
 */
export const draftLabel = (draft: Pick<DraftSummary, "drafted_by" | "edited">) =>
  draft.edited ? `${draftedBy(draft.drafted_by)}, edited by you` : draftedBy(draft.drafted_by);

/** The line a stale Draft shows above everything (DECISIONS.md, Values the ADRs rely on). */
export const STALE_LINE = "This case changed since the draft was made. Review it again.";

/** Why the server held the act for the reader, one sentence per reason, as the service words them. */
export const whyLines = draftReasonSentences;

/**
 * The send button's words: "Update 2 values" for a record's values, counting those ticked, as Ask
 * Attio's card counts; otherwise the confirmation's own verb, "Send" when it has none.
 */
export function sendLabel(
  draft: Pick<DraftDetail, "operation" | "fields">,
  ticked: number,
): string {
  if (draft.fields.some((f) => f.field.startsWith("values.")))
    return `Update ${ticked} ${ticked === 1 ? "value" : "values"}`;
  if (draft.operation === "decide") return "Decide";
  return "Send";
}

/**
 * Who wrote which characters after an edit, from who wrote them before: the text both versions
 * share at the start and the end keeps its writer, and whatever the reader typed between is
 * theirs. Stored on the server, never worked out from the text again (ADR 0013, section 6), so an
 * edit the reader undoes later still shows as theirs until they send.
 */
export function respan(before: string, after: string, spans: readonly Span[]): Span[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++;
  const writerAt = (i: number) =>
    spans.find((s) => i >= s.start && i < s.end)?.by ?? ("person" as const);
  const shift = after.length - before.length;
  const by = Array.from(after, (_, i) => {
    if (i < start) return writerAt(i);
    if (i >= after.length - end) return writerAt(i - shift);
    return "person" as const;
  });
  return merged(by);
}

/** Runs of one writer as spans. */
function merged(by: readonly Span["by"][]): Span[] {
  const out: Span[] = [];
  by.forEach((who, i) => {
    const last = out[out.length - 1];
    if (last && last.by === who && last.end === i) last.end = i + 1;
    else out.push({ start: i, end: i + 1, by: who });
  });
  return out;
}

/** The reader's changes as the Draft's input: edited values in, unticked optional fields out. */
export function editedInput(
  draft: Pick<DraftDetail, "input" | "amended_input" | "fields">,
  values: Record<string, unknown>,
  ticked: ReadonlySet<string>,
): Record<string, unknown> {
  const base = { ...(draft.amended_input ?? draft.input) } as Record<string, unknown>;
  const recordValues: Record<string, unknown> = {};
  let hasValues = false;
  for (const f of draft.fields) {
    const value = f.field in values ? values[f.field] : (f.value ?? f.proposed);
    if (f.field.startsWith("values.")) {
      hasValues = true;
      if (ticked.has(f.field)) recordValues[f.field.slice(7)] = value;
    } else if (ticked.has(f.field)) base[f.field] = value;
    else delete base[f.field];
  }
  if (hasValues) base.values = recordValues;
  return base;
}

/** A value as the page shows it on one line. */
export const shown = (value: unknown): string =>
  value === null || value === undefined
    ? "Empty"
    : typeof value === "string"
      ? value
      : JSON.stringify(value);
