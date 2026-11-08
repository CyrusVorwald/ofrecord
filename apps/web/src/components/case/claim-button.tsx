import type { CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { Kbd } from "@ofrecord/ui/components/kbd";
import { Tip } from "@ofrecord/ui/components/tip";
import { cn } from "@ofrecord/ui/lib/utils";
import { useId, useRef } from "react";
import { CommandButton, OFFLINE_REASON, OfflineNote } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { type Action, bind, useActions } from "@/lib/actions";
import { useCommand } from "@/lib/command";
import { focusShown } from "@/lib/focus";
import { useOnline } from "@/lib/online";
import { initialsOf, type Owner, ownerLabel, requirementOwner } from "@/lib/owner";
import { useSession } from "@/lib/session";
import { useActorNames } from "@/lib/tables";
import { say } from "@/lib/toasts";

// Assigning a pool to oneself and giving it back (2): one unconfirmed press, since it changes only who is asked,
// said in a toast whose Undo does the other, as Linear's assignee change is.

/** The case page's Assign to me or Unassign me, which the palette puts focus on. */
const CLAIM = "claim";

export const focusClaim = () => focusShown(document.getElementById(CLAIM));

/**
 * I assigns the reader and, pressed again, unassigns them, as Linear's I does (interaction standard
 * KB-3), from anywhere but a field, a dialog, or a menu; only one of the two is offered at a time.
 */
const CLAIM_KEY = bind("i");
export const claimKeys = { take: CLAIM_KEY, release: CLAIM_KEY } as const;
const verbs = { take: "Assign to me", release: "Unassign me" } as const;

/**
 * Assigning to the reader or unassigning them as an action (2): sent on one press, of the list's current row before the
 * requirement open beside it, the same one, so the key follows the row the reader is on. Offline or
 * sending, it says why it waits.
 */
export function claimAction(
  action: "take" | "release",
  claim: ReturnType<typeof useClaim>,
  scope: "row" | "requirement",
  element: () => HTMLElement | null,
  online: boolean,
): Action {
  const reason = online ? (claim.pending ? "Sending" : undefined) : OFFLINE_REASON;
  return {
    id: action,
    label: verbs[action],
    key: claimKeys[action],
    scope,
    rank: scope === "row" ? 1 : 0,
    kind: "command",
    element,
    enabled: reason === undefined,
    disabledReason: reason,
    run: claim[action],
  };
}

/**
 * Sends `claim-assignment` for one requirement: `take`, or `release` the reader's own claim. Once
 * applied, a toast says "Assigned Budget review to you" or "Unassigned you from Budget review" with
 * Undo, which sends the other. An undo that is refused says why at the control while it shows,
 * and in a toast once it has gone, as when the row has left My work (`useCommand`); one pressed
 * while a claim is still being sent says so in a toast and sends nothing.
 */
export function useClaim(
  {
    projectId,
    caseId,
    requirementId,
  }: { projectId: string; caseId: string; requirementId: string },
  onDone: (result: CaseDetail) => void,
) {
  const command = useCommand("claim-assignment", { projectId, caseId });
  // The claims out, counted as each is sent and answered, never in render: a toast's Undo holds
  // the render its press was made in, whose `command.isPending` is stale by the time it is pressed.
  const sending = useRef(0);
  // Whether it was applied, so an undo that was not says nothing more.
  const send = async (release: boolean, undoable = true): Promise<boolean> => {
    if (command.isPending) return false;
    sending.current += 1;
    const result = await command
      .send({ requirement_id: requirementId, ...(release ? { release: true } : {}) })
      .finally(() => {
        sending.current -= 1;
      });
    if (!result) return false;
    onDone(result);
    // Named as Linear names an undo's subject: "Assigned Budget review to you".
    const name = result.evaluation.requirements.find((r) => r.id === requirementId)?.name;
    const what = name ?? "it";
    const said = release ? `Unassigned you from ${what}` : `Assigned ${what} to you`;
    if (undoable) say(said, { undo: () => undo(!release, what) });
    return true;
  };
  // An Undo pressed while another claim of this requirement is out says so and sends nothing: the
  // claim out may itself be the other press, which a queued Undo would undo.
  const undo = (release: boolean, what: string) => {
    if (sending.current > 0) {
      say(`Not undone: ${what} is still being sent.`);
      return false;
    }
    return send(release, false);
  };
  return {
    take: () => void send(false),
    release: () => void send(true),
    pending: command.isPending,
    error: command.error,
  };
}

/** The owner's mark, 20 px: a dashed circle for a pool, else the taker's initials, the reader's in the accent. */
function OwnerGlyph({ owner, name }: { owner: Owner; name: string | null }) {
  if (owner.kind === "pool")
    return (
      <span
        aria-hidden
        className="size-5 shrink-0 rounded-full border border-dashed border-muted-foreground/60"
      />
    );
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-full text-xs leading-none font-medium tracking-tighter",
        owner.kind === "mine"
          ? "bg-brand text-brand-foreground"
          : "border border-input bg-background text-foreground",
      )}
    >
      {initialsOf(name ?? "")}
    </span>
  );
}

/** The owner's name for the glyph's initials: the reader's own, or the taker's. */
function useOwnerName(owner: Owner | null) {
  const session = useSession();
  const nameOf = useActorNames();
  if (!owner || owner.kind === "pool") return null;
  return owner.kind === "mine" ? session.actor.display_name : nameOf(owner.actorId);
}

/**
 * Whose a row of My work is, once someone took it (2): the taker's initials, the reader's in the
 * accent, named for a screen reader; nothing on an assignment that names its person. A pool no one
 * took is drawn only with `pools`, when the list mixes shared rows with the reader's own (IW-4):
 * where every row is shared the mark would repeat on each and say nothing.
 */
export function OwnerMark({ owner, pools = false }: { owner: Owner | null; pools?: boolean }) {
  const label = ownerLabel(owner ?? { kind: "mine", action: undefined }, useActorNames());
  const name = useOwnerName(owner);
  if (!owner || (owner.kind === "pool" && !pools)) return null;
  return (
    <span role="img" aria-label={label} className="flex shrink-0">
      <OwnerGlyph owner={owner} name={name} />
    </span>
  );
}

/**
 * Whose the requirement is, one quiet line above the decision (2): "Unassigned" with Assign to me,
 * "Assigned to you" with Unassign me, or "Assigned to Rowan Reviewer", by name, never by role
 * (whoDecides names who may decide); nothing when no one holds a pool. Each sends on one press,
 * and I presses whichever is offered while the requirement is shown.
 */
export function OwnershipLine({
  detail,
  requirement,
  onDone,
  compact = false,
}: {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
  onDone: (result: CaseDetail) => void;
  /** As a pane's header shows it: the glyph named by its words, then Assign to me or Unassign me. */
  compact?: boolean;
}) {
  const offline = `${useId()}-offline`;
  const online = useOnline();
  const reader = useSession().actor.id;
  const owner = requirementOwner(detail, requirement, reader);
  const name = useOwnerName(owner);
  const nameOf = useActorNames();
  const claim = useClaim(
    { projectId: detail.case.project_id, caseId: detail.case.id, requirementId: requirement.id },
    onDone,
  );
  const action = owner?.action;
  useActions(
    action
      ? [claimAction(action, claim, "requirement", () => document.getElementById(CLAIM), online)]
      : [],
  );
  if (!owner) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        {compact ? (
          <Tip label={ownerLabel(owner, nameOf)}>
            <span role="img" aria-label={ownerLabel(owner, nameOf)} className="flex">
              <OwnerGlyph owner={owner} name={name} />
            </span>
          </Tip>
        ) : (
          <>
            <OwnerGlyph owner={owner} name={name} />
            <span>{ownerLabel(owner, nameOf)}</span>
          </>
        )}
        {action && (
          <>
            {!compact && <span aria-hidden>·</span>}
            <CommandButton
              id={CLAIM}
              variant="ghost"
              size="xs"
              touch
              write={{ isPending: claim.pending }}
              aria-keyshortcuts={claimKeys[action].aria}
              aria-describedby={online ? undefined : offline}
              onClick={claim[action]}
              className="-mx-1 text-foreground"
            >
              {verbs[action]}
            </CommandButton>
            <Kbd aria-hidden className="max-md:hidden">
              {claimKeys[action].display}
            </Kbd>
          </>
        )}
      </p>
      <OfflineNote id={offline} />
      {claim.error && <ErrorMessage error={claim.error} />}
    </div>
  );
}
