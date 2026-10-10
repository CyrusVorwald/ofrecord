import type { CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { Kbd } from "@ofrecord/ui/components/kbd";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { Tip } from "@ofrecord/ui/components/tip";
import { cn } from "@ofrecord/ui/lib/utils";
import { useId } from "react";
import { CommandButton, OFFLINE_REASON, OfflineNote } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { type Action, bind, useActions } from "@/lib/actions";
import { useCommand } from "@/lib/command";
import { focusShown } from "@/lib/focus";
import { useOnline } from "@/lib/online";
import { initialsOf, type Owner, ownerLabel, requirementOwner } from "@/lib/owner";
import { usePendingIndicator } from "@/lib/pending";
import { useSession } from "@/lib/session";
import { useActorNames } from "@/lib/tables";
import { say } from "@/lib/toasts";

// Taking a pool and giving it back (2): one unconfirmed press, since it changes only who is asked,
// said in a toast whose Undo does the other, as Linear's assignee change is.

/** The case page's Take or Release, which the palette puts focus on. */
const CLAIM = "claim";

export const focusClaim = () => focusShown(document.getElementById(CLAIM));

/** The keys that take and release, from anywhere but a field, a dialog, or a menu. */
export const claimKeys = { take: bind("t"), release: bind("T", { shift: true }) } as const;
const verbs = { take: "Take", release: "Release" } as const;

/**
 * Taking or releasing as an action (2): sent on one press, of the list's current row before the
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
 * applied, a toast says "Taken" or "Released" with Undo, which sends the other; an undo that fails
 * says why at the control, as any press of it does.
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
  // Whether it was applied, so an undo that was not says nothing more.
  const send = async (release: boolean, undoable = true): Promise<boolean> => {
    if (command.isPending) return false;
    const result = await command.send({
      requirement_id: requirementId,
      ...(release ? { release: true } : {}),
    });
    if (!result) return false;
    onDone(result);
    if (undoable) say(release ? "Released" : "Taken", { undo: () => send(!release, false) });
    return true;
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
 * The owner column of My work's row (2): the owner's glyph, named and tipped by its words; where the
 * reader may take or release, a menu of that one item, sent on its choice. `pending` shows on the
 * control as it sends. On a phone it is 44 px; from 768 px 24 px.
 */
export function OwnerSlot({
  id,
  owner,
  claim,
  tabIndex,
}: {
  id: string;
  owner: Owner;
  claim: ReturnType<typeof useClaim>;
  tabIndex: number;
}) {
  const online = useOnline();
  const spinner = usePendingIndicator(claim.pending);
  const label = ownerLabel(owner, useActorNames());
  const glyph = <OwnerGlyph owner={owner} name={useOwnerName(owner)} />;
  const { action } = owner;
  if (!action)
    return (
      <Tip label={label}>
        <span role="img" aria-label={label} className="flex size-6 items-center justify-center">
          {glyph}
        </span>
      </Tip>
    );
  return (
    <DropdownMenu>
      <Tip label={label} shortcut={claimKeys[action].display}>
        <DropdownMenuTrigger
          render={
            <Button
              id={id}
              variant="ghost"
              size="icon-xs"
              touch
              tabIndex={tabIndex}
              aria-label={label}
              aria-keyshortcuts={claimKeys[action].aria}
              aria-busy={claim.pending || undefined}
              className="rounded-full"
            />
          }
        >
          {spinner ? <Spinner aria-hidden /> : glyph}
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="start" className="min-w-52">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{label}</DropdownMenuLabel>
          <DropdownMenuItem
            disabled={!online || claim.pending}
            onClick={claim[action]}
            className="max-md:min-h-11"
          >
            {claim.pending ? "Sending" : verbs[action]}
            <DropdownMenuShortcut>{claimKeys[action].display}</DropdownMenuShortcut>
          </DropdownMenuItem>
        </DropdownMenuGroup>
        {!online && (
          <p className="px-1.5 py-1 text-xs text-pretty text-muted-foreground">{OFFLINE_REASON}</p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Whose the requirement is, one quiet line above the decision (2): "Anyone with the Approver role"
 * with Take, "Taken by you" with Release, or "Taken by Rowan Reviewer"; nothing when no one holds a
 * pool. Take and Release send on one press, and t and Shift with T press them while the
 * requirement is shown.
 */
export function OwnershipLine({
  detail,
  requirement,
  onDone,
}: {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
  onDone: (result: CaseDetail) => void;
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
        <OwnerGlyph owner={owner} name={name} />
        <span>{ownerLabel(owner, nameOf)}</span>
        {action && (
          <>
            <span aria-hidden>·</span>
            <CommandButton
              id={CLAIM}
              variant="ghost"
              size="xs"
              touch
              pending={claim.pending}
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
