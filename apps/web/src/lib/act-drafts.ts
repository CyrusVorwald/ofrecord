import type { CaseCommandName } from "@ofrecord/schemas";
import { draftReasonSentences } from "@ofrecord/schemas/lists";
import { queryOptions } from "@tanstack/react-query";
import { apiFetch, type Output } from "./api";
import { keys } from "./keys";
import type { ProjectKey } from "./project-key";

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

/** The reader's open Drafts on one case: the case page's "Your draft" line. */
export const caseDrafts = (caseId: string) =>
  queryOptions({
    queryKey: keys.lists("drafts", { case_id: caseId }),
    queryFn: ({ signal }) => apiFetch("list-drafts", { case_id: caseId }, { signal }),
  });

export const draftOptions = (id: string) =>
  queryOptions({
    queryKey: keys.draft(id),
    queryFn: ({ signal }) => apiFetch("get-draft", { draft_id: id }, { signal }),
  });

/**
 * Where a Draft opens (P-A4, DECISIONS.md, where Drafts show): a decision in its case's own
 * decision panel, prefilled, with the conditions and the evidence above it, as Linear opens a draft
 * in the issue's own composer; every other act, and a decision whose case the reader cannot see, on
 * the Draft's own page.
 */
export function draftLink(draft: Pick<DraftSummary, "id" | "operation" | "case_id" | "subject">) {
  const { subject, case_id } = draft;
  if (draft.operation === "decide" && case_id && subject?.project_slug && subject.requirement_id)
    return {
      to: "/projects/$projectSlug/cases/$caseId",
      params: { projectSlug: subject.project_slug, caseId: case_id },
      search: { requirement: subject.requirement_id, draft: draft.id },
    } as const;
  return { to: "/drafts/$draftId", params: { draftId: draft.id } } as const;
}

/**
 * What a Draft's row names first: what it acts on, a case's title or a record's name, as Attio's
 * card heads itself "Update company / Airbnb"; for a Draft about neither, what sending it does.
 */
export const subjectName = (draft: Pick<DraftSummary, "subject" | "confirmation">): string =>
  draft.subject?.label ?? draft.confirmation;

/**
 * What a Draft acts on as words beside its act, where no column shows the case's number: "PUR Case
 * 2 · Laptop refresh", led by the Project's key when the reader sees several, so two cases numbered
 * alike are told apart; a record by its name.
 */
export function subjectWords(
  subject: DraftSummary["subject"],
  project: Pick<ProjectKey, "key"> | undefined,
): string {
  if (!subject) return "";
  if (subject.case_number === null) return subject.label;
  const number = `Case ${subject.case_number}`;
  return `${project ? `${project.key} ${number}` : number} · ${subject.label}`;
}

/**
 * The commands on a case, the only acts the server can rehearse (`dry_run`), so a Draft of one is
 * reviewed again against the case as it now stands; every other act runs no rehearsal and is never
 * sent one. Held to the contracts' own list by type.
 */
const caseCommands = [
  "decide",
  "reconfirm",
  "add-evidence",
  "set-fact",
  "add-requirement",
  "remove-requirement",
  "waive-requirement",
  "override-veto",
  "reassign",
  "claim-assignment",
  "reopen-requirement",
  "close-case",
  "reopen-case",
  "migrate-case",
] as const satisfies readonly CaseCommandName[];
// Every case command is listed: a contract added without a line here fails typecheck.
const _every: Exclude<CaseCommandName, (typeof caseCommands)[number]> extends never ? true : false =
  true;
void _every;

export const isCaseCommand = (operation: string): operation is CaseCommandName =>
  (caseCommands as readonly string[]).includes(operation);

/**
 * The words that join outside parties for the "Visible to …" line (DECISIONS.md, the Draft page
 * strings), as Slack's composer names a channel's audience before sending: "Ferncliff Housing
 * Alliance", "A and B", "A, B, and C".
 */
export function audienceWords(names: readonly string[]): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}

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
