import { operations } from "@ofrecord/schemas/operations";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ActionsMenu } from "@/components/actions-menu";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { GroupHeading, ListGroup, ListRow, rowStandard } from "@/components/list-rows";
import { RowMenu } from "@/components/row-menu";
import type { Action } from "@/lib/actions";
import { formatAge } from "@/lib/format";
import { keys } from "@/lib/keys";
import type { MemberStatus } from "@/lib/members";
import { mayRun, useSession } from "@/lib/session";
import { type Participant, type Project, participantList } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useWrite } from "@/lib/writes";
import { useOfflineReason } from "./settings-layout";

/** What a participant's row says of them: disabled, when a case last asked them, or never. */
export const participantStanding = (p: Participant, now: Date = new Date()): string => {
  if (p.disabled_at) return "Disabled";
  if (!p.last_asked_at) return "Not asked yet";
  const age = formatAge(p.last_asked_at, now);
  return age === "now" ? "Asked just now" : `Last asked ${age} ago`;
};

/** Whether a participant answers the members' search: their name, email, or party holds `q`. */
export const participantMatches = (p: Participant, q: string | undefined): boolean => {
  if (!q) return true;
  const typed = q.toLowerCase();
  return [p.display_name, p.email, p.party_name].some((s) => s.toLowerCase().includes(typed));
};

/**
 * The people outside the organization who act by link (wave 7, SET-X4), after the members and the
 * Apps, as Slack's admin lists its guests: each with their party, when a case last asked them, and
 * a menu to open their party and to disable them, confirmed in place, since disabling stops their
 * links at once and is never undone from a toast; inviting the address again brings them back.
 */
export function OutsideParticipants({
  q,
  status,
  project,
}: {
  q: string | undefined;
  /** The members' status filter: Removed shows the disabled alone; Active or Invited, none. */
  status: MemberStatus | undefined;
  /** A project to open a party's record under, as a case's link to its party does. */
  project: Project | undefined;
}) {
  const may = mayRun(useSession(), "list-participants");
  const all = useQuery({ ...participantList, enabled: may }).data?.items ?? [];
  if (status === "active" || status === "invited") return null;
  const disabledOnly = status === "removed";
  const shown = all.filter(
    (p) => participantMatches(p, q) && (!disabledOnly || p.disabled_at !== null),
  );
  if (shown.length === 0) return null;
  return (
    <section aria-label="Outside participants">
      <GroupHeading name="Outside participants" count={shown.length} layout="plain" />
      <ListGroup name="Outside participants" layout="plain">
        {shown.map((p) => (
          <ParticipantRow key={p.actor_id} participant={p} project={project} />
        ))}
      </ListGroup>
    </section>
  );
}

/** A participant's row menu control, where focus returns from its Disable question. */
const actionsId = (actorId: string) => `participant-${actorId}-actions`;

function ParticipantRow({
  participant: p,
  project,
}: {
  participant: Participant;
  project: Project | undefined;
}) {
  const navigate = useNavigate();
  const offline = useOfflineReason();
  const [disabling, setDisabling] = useState(false);
  const disable = useWrite("disable-external-participant", {
    invalidates: [keys.lists("participants"), keys.lists("records"), keys.lists("cases")],
  });
  const openParty = () =>
    project &&
    navigate({
      to: "/projects/$projectSlug/objects/$objectSlug/records/$recordId",
      params: { projectSlug: project.slug, objectSlug: "party", recordId: p.party_record_id },
    });
  const actions: Action[] = [
    ...(project
      ? [
          {
            id: "open-party",
            label: `Open ${p.party_name}`,
            scope: "row" as const,
            kind: "navigate" as const,
            run: openParty,
          },
        ]
      : []),
    ...(p.disabling
      ? [
          {
            id: "disable-participant",
            label: "Disable",
            scope: "row" as const,
            kind: "focus" as const,
            opens: true,
            destructive: true,
            run: () => setDisabling(true),
          },
        ]
      : []),
  ];
  const standing = participantStanding(p);
  return (
    <RowMenu label={p.display_name} actions={actions} render={<li className="flex flex-col" />}>
      <ListRow
        layout="plain"
        aria-label={[p.display_name, p.email, p.party_name, standing].join(", ")}
        className={`flex-col items-start max-md:pr-12 md:flex-row md:flex-nowrap md:gap-x-3 ${rowStandard.two} ${p.disabled_at ? "text-muted-foreground" : ""}`}
      >
        <span className="flex min-w-0 flex-col max-md:w-full md:w-52 md:shrink-0">
          <span data-row-title className={`truncate ${rowStandard.title}`}>
            {p.display_name}
          </span>
          <span className={`truncate ${rowStandard.meta}`}>{p.email}</span>
        </span>
        <span className="min-w-0 truncate text-xs leading-4 max-md:w-full md:flex-1">
          {p.party_name}
        </span>
        <span className="text-xs text-muted-foreground md:w-48 md:shrink-0 md:text-right">
          {standing}
        </span>
        {actions.length > 0 && (
          <ActionsMenu
            id={actionsId(p.actor_id)}
            label={`Actions for ${p.display_name}`}
            onRow
            className="max-md:absolute max-md:top-1 max-md:right-1 md:-my-1.5 md:shrink-0"
            actions={actions.map((a) => ({
              label: a.label,
              run: () => void a.run(),
              ...(a.opens ? { opens: true } : {}),
              ...(a.destructive ? { destructive: true } : {}),
            }))}
          />
        )}
      </ListRow>
      {p.disabling && (
        // Asked first in a dialog over the page, opened from the row's menu (review S8).
        <ConfirmDialog
          open={disabling}
          title={`Disable ${p.display_name}?`}
          text={p.disabling.confirmation || operations["disable-external-participant"].confirmation}
          action="Disable"
          pending={disable.isPending}
          error={disable.error}
          describedBy={offline}
          onConfirm={() =>
            disable.mutateAsync({ actor_id: p.actor_id }).then(
              () => {
                setDisabling(false);
                say(`Disabled ${p.display_name}. Their links no longer work.`);
              },
              () => {},
            )
          }
          onCancel={() => {
            disable.reset();
            setDisabling(false);
          }}
          // A right press on the row focuses nothing first, so focus goes back to the row's own
          // menu control, as it does when that control opened it.
          finalFocus={() => document.getElementById(actionsId(p.actor_id))}
        />
      )}
    </RowMenu>
  );
}
