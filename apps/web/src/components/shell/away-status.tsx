import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@ofrecord/ui/components/dropdown-menu";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { awayOf } from "@/lib/delegations";
import { keys } from "@/lib/keys";
import { mayDelegate, type Session } from "@/lib/session";
import { delegationList, useActorNamesLater } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useWrite } from "@/lib/writes";

const invalidates = [
  keys.lists("delegations"),
  keys.lists("assignments"),
  keys.lists("members"),
  keys.everyCase(),
];
const UNDONE = "Undo of ending the away a moment before.";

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
 * The user menu's away items: the away line with End now, which revokes those delegations, said in
 * a toast whose Undo delegates the rest of their time again; or Set yourself away, which opens the
 * Delegate form on All my projects.
 */
export function AwayItems({ session, offline }: { session: Session; offline: boolean }) {
  const away = useAway(session);
  const navigate = useNavigate();
  const revoke = useWrite("revoke-delegation", { invalidates });
  const again = useWrite("delegate", { invalidates });
  const againAcross = useWrite("delegate-across-projects", { invalidates });
  if (!mayDelegate(session)) return null;
  const end = async () => {
    const ended = away?.delegations ?? [];
    // Made together, a group ends with one revoke.
    const seen = new Set<string>();
    for (const d of ended) {
      if (d.group_id && seen.has(d.group_id)) continue;
      if (d.group_id) seen.add(d.group_id);
      await revoke.mutateAsync({ project_id: d.project_id, delegation_id: d.id });
    }
    say("You are back. Your delegations ended.", {
      // Each made again for the rest of its time, those made together together.
      undo: async () => {
        for (const d of ended) {
          if (d.group_id && !seen.delete(d.group_id)) continue;
          const common = {
            to_actor_id: d.to_actor_id,
            requirement_kinds: d.requirement_kinds,
            ends_at: d.ends_at,
            reason: UNDONE,
          };
          if (d.group_id)
            await againAcross.mutateAsync({
              project_ids: ended.filter((e) => e.group_id === d.group_id).map((e) => e.project_id),
              ...common,
            });
          else await again.mutateAsync({ project_id: d.project_id, ...common });
        }
      },
    });
  };
  return (
    <>
      <DropdownMenuGroup>
        {away ? (
          <>
            <DropdownMenuLabel className="max-w-64 font-normal text-pretty text-muted-foreground">
              {away.sentence}
            </DropdownMenuLabel>
            <DropdownMenuItem disabled={offline} onClick={() => void end().catch(() => {})}>
              End now
            </DropdownMenuItem>
          </>
        ) : (
          <DropdownMenuItem
            onClick={() =>
              void navigate({ to: "/settings/delegations", search: { open: true, away: true } })
            }
          >
            Set yourself away
          </DropdownMenuItem>
        )}
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
    </>
  );
}
