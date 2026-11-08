import type { CaseCommandName } from "@ofrecord/schemas";
import { draftReasonSentences } from "@ofrecord/schemas/lists";
import { UNDO_DEADLINE_MS } from "@ofrecord/schemas/undo";
import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { ApiError, apiFetch, type Output } from "./api";
import { counted } from "./format";
import { type Key, keys } from "./keys";
import type { ProjectKey } from "./project-key";
import { scopes, usePendingValue, useUndoableWrite } from "./writes";

// A Draft the assistant or an outside client prepared for the reader (ADR 0013, section 4;
// docs/client/drafts.md, Drafts): its reads, and the pure rules its page follows, the label,
// the staleness line, the send button's words, and who wrote which part of each text.

export type DraftDetail = Output<"get-draft">;
export type DraftSummary = Output<"list-drafts">["items"][number];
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
  "remind",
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

/**
 * Where the label names the drafter: "Drafted by the assistant" for OfRecord's own assistant, read
 * from the channel and not the words the server names it by, and "Drafted in Claude" for an app.
 */
const draftedBy = ({
  drafted_via,
  drafted_by,
}: Pick<DraftSummary, "drafted_via" | "drafted_by">) =>
  drafted_via === "assistant" ? `Drafted by ${drafted_by}` : `Drafted in ${drafted_by}`;

/**
 * The label a Draft carries until it is sent, in words, never by colour alone (DECISIONS.md, the
 * labels): who drafted it, and once the reader changed anything, that they did.
 */
export const draftLabel = (draft: Pick<DraftSummary, "drafted_via" | "drafted_by" | "edited">) =>
  draft.edited ? `${draftedBy(draft)}, edited by you` : draftedBy(draft);

/** The line a stale Draft shows above everything (DECISIONS.md, Values the ADRs rely on). */
export const STALE_LINE = "This case changed since the draft was made. Review it again.";

/** Why the server held the act for the reader, one sentence per reason, as the service words them. */
export const whyLines = draftReasonSentences;

/** Whether a Draft sets a record's values one by one. */
const setsValues = (draft: Pick<DraftDetail, "fields">) =>
  draft.fields.some((f) => f.field.startsWith("values."));

/**
 * The Draft page's heading, the server's noun phrase for what sending makes, with the confirmation
 * under it (CP-10): "New page: Case brief, 7 October 2026", "Decision on Approval".
 */
export const draftTitle = (draft: Pick<DraftDetail, "title">): string => draft.title ?? "Draft";

/**
 * The send button's words, the act the server names ("Create page", "Post comment", "Decide";
 * "Send" for others): for a record's values, "Update 2 values", counting those ticked, as Ask
 * Attio's card counts.
 */
export function sendLabel(draft: Pick<DraftDetail, "fields" | "act">, ticked: number): string {
  if (setsValues(draft)) return `Update ${counted(ticked, "value")}`;
  return draft.act ?? "Send";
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

/** When each discard still being sent was pressed, by the input it is sent with. */
const pressed = new WeakMap<object, string>();

/**
 * The Draft `draftId` as read, shown discarded while its discard is sent (web A-3), with the
 * instant it was pressed, so what the discard offers (Restore) shows with it (review 6). A refused
 * discard stops being sent, and the Draft shows as read again.
 */
export function useShownDraft(draftId: string): DraftDetail {
  const read = useSuspenseQuery(draftOptions(draftId)).data;
  const discarding = useDiscarding(draftId);
  return discarding === undefined
    ? read
    : { ...read, status: "discarded", discard_reason: null, resolved_at: discarding };
}

/**
 * When the discard of the Draft `draftId` still being sent was pressed, or undefined while none
 * is: what shows a Draft discarded at once, on its page and in the brief.
 */
export function useDiscarding(draftId: string): string | undefined {
  return usePendingValue<object>(scopes.draft(draftId))
    .map((input) => pressed.get(input))
    .findLast((at) => at !== undefined);
}

/**
 * Discards the Draft `draftId` at once with Undo in a toast (interaction standard FB-1, FB-4;
 * discard-draft is a soft write of tier 1, the Draft kept, marked discarded): shown discarded at
 * once (`useShownDraft`) and sent at once, so a closed tab loses nothing, and Undo is
 * `restore-draft`, a write of its own in the same scope, so it never overtakes the discard, which
 * the server takes while it holds the discard (`UNDO_HOLD_MS`; eow-c C8). The toast's deadline
 * keeps Undo inside that hold, counted from the press. `onUndo` puts back what the caller
 * changed; `onFail` hears a refused discard, said in `NOT_DISCARDED`'s words when the Draft was
 * sent first. A caller names what else reads the Draft (`invalidates`, the brief's read) and what
 * the toast calls it (`title`, "Discarded the brief"); `pending` and `reset` let a button wait on it.
 */
export function useDiscardDraft(
  draftId: string,
  { invalidates = [], title = "Discarded the draft" }: { invalidates?: Key[]; title?: string } = {},
) {
  const write = useUndoableWrite("discard-draft", {
    invalidates: [keys.lists("drafts"), keys.draft(draftId), ...invalidates],
    scope: scopes.draft(draftId),
  });
  return {
    hold: (onUndo?: () => void, onFail?: (error: Error) => void) => {
      const input = { draft_id: draftId };
      pressed.set(input, now());
      write
        .sendSaying(input, {
          title,
          revert: async (send) => {
            await send("restore-draft", { draft_id: draftId });
            onUndo?.();
          },
          deadline: UNDO_DEADLINE_MS,
        })
        .catch((error: Error) => onFail?.(notDiscarded(error)));
    },
    error: write.error ? notDiscarded(write.error) : undefined,
    pending: write.isPending,
    reset: write.reset,
  };
}

/** Now, as the server writes an instant. */
const now = () => new Date().toISOString();

/**
 * A discard refused because the Draft was sent meanwhile, in this tab or another (review R2-N2):
 * said as what happened, not as the server's bare conflict.
 */
const NOT_DISCARDED = "The draft was not discarded: it was sent first, here or in another tab.";
const notDiscarded = (error: Error) =>
  error instanceof ApiError && error.code === "conflict"
    ? // Still the server's conflict, so `ErrorMessage` says its sentence, not a fault of the page.
      new ApiError(error.status, {
        error: { code: error.code, message: NOT_DISCARDED, request_id: error.requestId },
      })
    : error;
