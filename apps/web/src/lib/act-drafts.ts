import type { CaseCommandName } from "@ofrecord/schemas";
import { draftReasonSentences } from "@ofrecord/schemas/lists";
import { respan } from "@ofrecord/schemas/provenance";
import { UNDO_DEADLINE_MS } from "@ofrecord/schemas/undo";
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { ApiError, apiFetch, type Output } from "./api";
import { keys } from "./keys";
import type { ProjectKey } from "./project-key";
import { say, unsay } from "./toasts";
import { sendWrite, useWrite } from "./writes";

// A Draft the assistant or an outside client prepared for the reader (ADR 0013, section 4;
// docs/client-architecture.md, Drafts): its reads, and the pure rules its page follows, the label,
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
  if (setsValues(draft)) return `Update ${ticked} ${ticked === 1 ? "value" : "values"}`;
  return draft.act ?? "Send";
}

export { respan };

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

/**
 * Discards the Draft `draftId` at once with Undo in a toast (interaction standard FB-1, FB-4;
 * discard-draft is a soft write of tier 1, the Draft kept, marked discarded): painted discarded at
 * once and sent at once, so a closed tab loses nothing, and Undo is `restore-draft`, a write of
 * its own, which the server takes while it holds the discard (`UNDO_HOLD_MS`; eow-c C8). The
 * toast's deadline keeps Undo inside that hold, counted from the press. `onUndo` puts back what
 * the caller changed; `onFail` hears a refused discard, said in `NOT_DISCARDED`'s words when the
 * Draft was sent first.
 */
export function useDiscardDraft(draftId: string) {
  const queryClient = useQueryClient();
  const invalidates = [keys.lists("drafts"), keys.draft(draftId)];
  const write = useWrite("discard-draft", { invalidates });
  const shown = draftOptions(draftId).queryKey;
  return {
    hold: (onUndo?: () => void, onFail?: (error: Error) => void) => {
      const pressed = Date.now();
      // Painted with its instant, so what the discard offers (Restore) shows with it (review 6).
      queryClient.setQueryData(shown, (d) =>
        d
          ? {
              ...d,
              status: "discarded" as const,
              discard_reason: null,
              resolved_at: new Date(pressed).toISOString(),
            }
          : d,
      );
      const answered = write.mutateAsync({ draft_id: draftId });
      const id = say("Discarded the draft", {
        undo: async () => {
          if (
            !(await answered.then(
              () => true,
              () => false,
            ))
          )
            return false;
          try {
            await sendWrite(queryClient, "restore-draft", { draft_id: draftId }, { invalidates });
            onUndo?.();
            return true;
          } catch (error) {
            say(error instanceof Error ? error.message : "The draft could not be restored.");
            return false;
          }
        },
        deadline: Math.max(0, UNDO_DEADLINE_MS - (Date.now() - pressed)),
      });
      answered.catch((error: Error) => {
        unsay(id);
        void queryClient.invalidateQueries({ queryKey: shown });
        onFail?.(notDiscarded(error));
      });
    },
    error: write.error ? notDiscarded(write.error) : undefined,
  };
}

/**
 * A discard refused because the Draft was sent meanwhile, in this tab or another (review R2-N2):
 * said as what happened, not as the server's bare conflict.
 */
const NOT_DISCARDED = "The draft was not discarded: it was sent first, here or in another tab.";
const notDiscarded = (error: Error) =>
  error instanceof ApiError && error.code === "conflict" ? new Error(NOT_DISCARDED) : error;
