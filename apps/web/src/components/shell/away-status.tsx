import type { DelegationRow } from "@ofrecord/schemas";
import { UNDO_DEADLINE_MS } from "@ofrecord/schemas/undo";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@ofrecord/ui/components/dropdown-menu";
import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { awayOf, delegationReads } from "@/lib/delegations";
import { mayDelegate, type Session } from "@/lib/session";
import { delegationList, useActorNamesLater } from "@/lib/tables";
import { say, sayWhile } from "@/lib/toasts";
import { useWrite } from "@/lib/writes";

const invalidates = delegationReads;
const UNDONE = "Undo of ending the away a moment before.";

/**
 * Revokes each of `holding` in turn, those made together with one revoke, stopping at the first
 * refused: what ended, and the refusal's sentence.
 */
async function revokeAll(
  holding: DelegationRow[],
  revoke: (d: DelegationRow) => Promise<unknown>,
): Promise<{ ended: DelegationRow[]; refusal?: string }> {
  const ended: DelegationRow[] = [];
  for (const d of holding) {
    if (ended.includes(d)) continue;
    try {
      await revoke(d);
    } catch (e) {
      return {
        ended,
        refusal: e instanceof Error ? e.message : "A delegation could not be ended.",
      };
    }
    ended.push(...holding.filter((e) => e === d || (d.group_id && e.group_id === d.group_id)));
  }
  return { ended };
}

/**
 * Whether an I'm back is on its way (final review C22): held outside the menu, which closes as it
 * is pressed, so its item reads "Ending…" and refuses a second press until the server has answered,
 * and no second toast offers a second Undo that would delegate twice.
 */
let ending = false;
const endingListeners = new Set<() => void>();
const setEnding = (next: boolean) => {
  ending = next;
  for (const listener of endingListeners) listener();
};
const subscribeEnding = (listener: () => void) => {
  endingListeners.add(listener);
  return () => {
    endingListeners.delete(listener);
  };
};
const useEnding = () =>
  useSyncExternalStore(
    subscribeEnding,
    () => ending,
    () => false,
  );

/**
 * The reader's away status (wave 7, SA-6), as Slack's avatar menu says "Pause notifications until":
 * away while a delegation they made is in force, so it rests on the engine's delegations and no
 * one is skipped; the reader is still asked. Read for whoever may delegate.
 */
export function useAway(session: Session) {
  const may = mayDelegate(session);
  const delegations = useQuery({ ...delegationList, enabled: may }).data?.items ?? [];
  const nameOf = useActorNamesLater(may && delegations.length > 0);
  return may ? awayOf(delegations, session.actor.id, nameOf) : undefined;
}

/**
 * The user menu's away items: the away line with I'm back, which revokes those delegations, said
 * in a toast whose Undo delegates the rest of their time again; or Away…, which opens the away
 * dialog (wave 7, daily walkthrough D-16).
 */
export function AwayItems({
  session,
  offline,
  onAway,
  onBack = () => {},
}: {
  session: Session;
  offline: boolean;
  onAway: () => void;
  /** I'm back pressed: on a phone the sidebar's sheet steps aside, so its toast's Undo is in reach. */
  onBack?: () => void;
}) {
  const away = useAway(session);
  const revoke = useWrite("revoke-delegation", { invalidates });
  const again = useWrite("delegate", { invalidates });
  const againAcross = useWrite("delegate-across-projects", { invalidates });
  const isEnding = useEnding();
  if (!mayDelegate(session)) return null;
  /** Delegates again, for the rest of its time, what an End now ended: those made together, together. */
  const redelegate = async (ended: DelegationRow[]) => {
    const done = new Set<string>();
    for (const d of ended) {
      if (d.group_id && done.has(d.group_id)) continue;
      const common = {
        to_actor_id: d.to_actor_id,
        requirement_kinds: d.requirement_kinds,
        ends_at: d.ends_at,
        ...(d.time_zone ? { time_zone: d.time_zone } : {}),
        reason: UNDONE,
      };
      if (d.group_id) {
        done.add(d.group_id);
        await againAcross.mutateAsync({
          project_ids: ended.filter((e) => e.group_id === d.group_id).map((e) => e.project_id),
          ...common,
        });
      } else await again.mutateAsync({ project_id: d.project_id, ...common });
    }
  };
  /**
   * Ends every delegation the reader is away on, a group with one revoke. One refused partway is
   * said with how many ended, since the menu that asked has closed, and Undo brings back only
   * those that did.
   */
  const end = async () => {
    if (ending) return;
    setEnding(true);
    // The menu has closed with the press, so its pending state is said where the reader looks,
    // until the server answers (FB-2; eow-c review 7).
    const sending = sayWhile("Ending your delegations…");
    // The server holds the delegates' news from its first revoke, so Undo's time counts from the
    // press, not from the last answer (final review C21).
    const pressed = Date.now();
    try {
      const holding = away?.delegations ?? [];
      const { ended, refusal } = await revokeAll(holding, (d) =>
        revoke.mutateAsync({ project_id: d.project_id, delegation_id: d.id }),
      );
      const title = refusal
        ? `${ended.length} of ${holding.length} delegations ended. ${refusal}`
        : "You are back. Your delegations ended.";
      const deadline = Math.max(0, UNDO_DEADLINE_MS - (Date.now() - pressed));
      say(title, ended.length ? { undo: () => redelegate(ended), deadline } : {});
    } finally {
      sending.close();
      setEnding(false);
    }
  };
  return (
    <>
      <DropdownMenuGroup>
        {away ? (
          <>
            <DropdownMenuLabel className="max-w-64 font-normal text-pretty text-muted-foreground">
              {away.sentence}
            </DropdownMenuLabel>
            <DropdownMenuItem
              disabled={offline || isEnding}
              onClick={() => {
                onBack();
                void end();
              }}
            >
              {isEnding ? "Ending…" : "I'm back"}
            </DropdownMenuItem>
          </>
        ) : (
          <DropdownMenuItem onClick={onAway}>Away…</DropdownMenuItem>
        )}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
    </>
  );
}
