import { Alert, AlertDescription, AlertTitle } from "@ofrecord/ui/components/alert";
import { Button } from "@ofrecord/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { SparklesIcon } from "lucide-react";
import { useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { textLink } from "@/components/tab-link";
import {
  caseDrafts,
  type DraftDetail,
  type DraftSummary,
  draftLabel,
  draftLink,
  draftOptions,
  useDiscardDraft,
} from "@/lib/act-drafts";
import type { ApiError } from "@/lib/api";
import type { CaseSearch } from "@/lib/case";
import { draftedOutcome } from "@/lib/draft-decision";
import { focusShown } from "@/lib/focus";
import { say } from "@/lib/toasts";

/**
 * A decision the reader's outside client or the assistant drafted on this requirement (P-A4;
 * DECISIONS.md, on the Case "Your draft"): the one waiting, and the one the decision panel opened
 * with, which the address names (`?draft=`), read in full for its input.
 */
export function useDraftHere(caseId: string, requirementId: string) {
  const named = useSearch({ strict: false, select: (s) => (s as { draft?: string }).draft });
  const waiting = useQuery({
    ...caseDrafts(caseId),
    select: (data) =>
      data.items.find(
        (d) =>
          d.operation === "decide" &&
          d.subject?.requirement_id === requirementId &&
          (d.status === "open" || d.status === "stale"),
      ),
  }).data;
  const opened = useQuery({ ...draftOptions(named ?? ""), enabled: named !== undefined }).data;
  const shown =
    opened && opened.id === waiting?.id && opened.subject?.requirement_id === requirementId
      ? opened
      : undefined;
  return { waiting, shown };
}

/**
 * The line that says a Draft waits on the decision, quiet, with the one control that opens the
 * panel prefilled: "Your draft from Claude Code: Approve ends Case 4 as approved. Review".
 */
export function DraftWaits({ draft }: { draft: DraftSummary }) {
  const from = draft.drafted_by === "the assistant" ? "the assistant" : draft.drafted_by;
  return (
    <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
      <SparklesIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="text-pretty">
        Your draft from {from}: {draft.confirmation}{" "}
        <Link {...draftLink(draft)} className={textLink}>
          Review
        </Link>
      </span>
    </p>
  );
}

/**
 * Above the panel the Draft opened, who drafted it in words beside a mark (never by colour alone),
 * and Discard, done at once with Undo, the drafter told only once the Undo has passed
 * (`useDiscardDraft`); pressing the drafted Outcome sends it as the reader.
 */
export function DraftedHeader({ draft }: { draft: DraftDetail }) {
  const navigate = useNavigate();
  const discard = useDiscardDraft(draft.id);
  const leave = () =>
    void navigate({
      to: ".",
      search: ({ draft: _draft, ...prev }: CaseSearch): CaseSearch => prev,
    });
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      <SparklesIcon aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">{draftLabel(draft)}</span>
      {discard.error && <ErrorMessage error={discard.error} />}
      <Button
        id={DISCARD_DRAFT}
        variant="ghost"
        size="xs"
        touch
        onClick={() => {
          // Done at once, with Undo: the panel leaves the draft, and Undo brings it back here
          // alone, on the page it was discarded from (review R2-N2), focus on Discard draft again.
          const from = `${window.location.pathname}${window.location.search}`;
          discard.hold(
            () => {
              const at = new URL(from, window.location.origin);
              if (window.location.pathname !== at.pathname) return;
              at.searchParams.set("draft", draft.id);
              void navigate({ href: `${at.pathname}${at.search}` }).then(() =>
                requestAnimationFrame(() => focusShown(document.getElementById(DISCARD_DRAFT))),
              );
            },
            // The panel has left the Draft, so a refusal is said where the reader is.
            (error) => say(error.message),
          );
          leave();
        }}
      >
        Discard draft
      </Button>
    </div>
  );
}

/** Discard draft, where focus comes back once Undo has brought the Draft back. */
const DISCARD_DRAFT = "discard-draft";

/**
 * A conflict the server answered a press with: its sentence and what changed, and, for a send of
 * the Draft the panel opened with (`draft`) while it can still be sent, Review again, which keeps the
 * reason as typed and puts focus on the drafted Outcome, whose confirmation is now for the case as
 * it stands (ADR 0013, section 5). The notice keeps its place once reviewed, so nothing moves.
 */
export function DraftConflict({
  conflict,
  draft,
  onReviewAgain,
}: {
  conflict: ApiError | undefined;
  draft: DraftDetail | undefined;
  onReviewAgain: (outcome: string) => void;
}) {
  const [reviewed, setReviewed] = useState<string[] | null>(null);
  const shown = conflict?.changes ?? reviewed;
  if (!conflict && !reviewed) return null;
  const outcome = draft ? draftedOutcome(draft) : "";
  // Only for a refused send of the Draft itself (`draft` is given only then), while it can still be
  // sent: a plain decision's conflict, or a Draft sent or discarded elsewhere, offers nothing.
  const again = conflict && draft && (draft.status === "open" || draft.status === "stale");
  return (
    <Alert role="status">
      <AlertTitle>
        {conflict ? conflict.message : `Reviewed again. Press ${outcome} to send it.`}
      </AlertTitle>
      <AlertDescription>
        {shown?.map((sentence) => (
          <p key={sentence}>{sentence}</p>
        ))}
        {again && (
          <div>
            <Button
              variant="outline"
              size="sm"
              touch
              onClick={() => {
                setReviewed(conflict.changes ?? []);
                onReviewAgain(outcome);
              }}
            >
              Review again
            </Button>
          </div>
        )}
      </AlertDescription>
    </Alert>
  );
}
