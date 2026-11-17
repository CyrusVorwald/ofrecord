import { organizationOnly, roleSummary } from "@ofrecord/schemas/permission-text";
import { UNDO_DEADLINE_MS } from "@ofrecord/schemas/undo";
import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { CheckIcon, ChevronLeftIcon, PlusIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { AnchoredLayer } from "@/components/anchored-form";
import { OFFLINE_REASON } from "@/components/command-button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorMessage } from "@/components/error-message";
import type { Output } from "@/lib/api";
import { focusShown, useFocusOn } from "@/lib/focus";
import { keys } from "@/lib/keys";
import { nextRow } from "@/lib/next-row";
import { type Session, useSession } from "@/lib/session";
import type { Member, Project } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useUndoableWrite, useWrite } from "@/lib/writes";
import { RevokeDialog } from "./member-forms";
import { useOfflineReason } from "./settings-layout";

type Grant = Output<"list-role-grants">["items"][number];
type Role = Output<"list-roles">["items"][number];

/** The reason an Undo records, so the audit log says why the role came back. */
const UNDO_CHANGE = "Undo of the role change a moment before.";
const UNDO_REVOKE = "Undo of the revoke a moment before.";
const UNDO_GRANT = "Undo of the grant a moment before.";

/** A member's "Add role" chip, which the row's menu presses too. */
export const addRoleId = (memberId: string) => `add-role-${memberId}`;

/** A grant's chip, by id, which focus returns to once its popover closes or its role changed. */
export const chipId = (grantId: string) => `role-chip-${grantId}`;

/** A grant as a chip says it: "Approver · Purchasing", "Admin · Organization". */
const chipLabel = (role: string, project: string | undefined) =>
  `${role} · ${project ?? "Organization"}`;

/** A grant as a sentence says it: "Approver in Purchasing", "Admin across the organization". */
export const grantLine = (role: string, project: string | undefined) =>
  project ? `${role} in ${project}` : `${role} across the organization`;

/**
 * Whether the reader changes grants in a place: who manages members across the organization
 * anywhere, a project's administrator in their project, as the server checks it.
 */
export const administersPlace = (session: Session, projectId: string | null) =>
  session.permissions.organization.includes("org.members.manage") ||
  (projectId !== null &&
    (session.permissions.organization.includes("project.manage") ||
      (session.permissions.projects[projectId] ?? []).includes("project.manage")));

/** The roles a grant in a place may be: in a project, only those with no organization permission. */
const rolesIn = (roles: Role[], projectId: string | null) =>
  projectId === null ? roles : roles.filter((r) => !organizationOnly(r.permissions));

/**
 * Whether a role held in a place lets its holder change that place's grants, by the server's rule
 * (`requireAdministration`, service organization/admin.ts): across the organization only managing
 * members does; in a project, managing it or managing members. The reader's own grant of such a
 * role is changed away or revoked only after asking, with no Undo, which could not succeed
 * (review R2-B1). Their other grants are not counted, so it asks when in doubt.
 */
const administersWith = (role: Role | undefined, projectId: string | null) =>
  !!role?.permissions.some(
    (p) => p === "org.members.manage" || (projectId !== null && p === "project.manage"),
  );

/** Up and Down move through a picker's choices, Home and End to its ends. */
function moveThrough(event: KeyboardEvent<HTMLElement>) {
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLElement>("[role=menuitemradio],[role=menuitem]"),
  ];
  const at = items.indexOf(document.activeElement as HTMLElement);
  const to =
    event.key === "ArrowDown"
      ? at + 1
      : event.key === "ArrowUp"
        ? at - 1
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : undefined;
  if (to === undefined) return;
  event.preventDefault();
  items[(to + items.length) % items.length]?.focus();
}

/**
 * A member's roles as chips, each opening a popover anchored to it with its place's roles, each
 * with its meaning, the current one checked and those the member already holds there marked:
 * picking another changes it in one press, one act (`change-role`), waiting for the server as a
 * change of who may act does (interaction standard FB-2), then says so in a toast whose Undo puts
 * the old role back, never taking a grant the change did not make (review B1); changing the
 * reader's own administration away asks first and has no Undo (review B2). The popover's last item
 * removes the role. "Add role" opens the same picker with the place first, never chosen for the
 * reader (admin walkthrough 3.1 to 3.4; GitHub's Change role, Notion's role dropdown).
 */
export function RoleChips({
  member,
  you,
  grants,
  roles,
  projects,
  focusRow,
}: {
  member: Member;
  you: boolean;
  grants: Grant[];
  roles: Role[];
  projects: Project[];
  /** Where focus goes once the chip it was on is gone. */
  focusRow: () => HTMLElement | null;
}) {
  const session = useSession();
  // Here, not in a chip, so an Undo run after its chip is gone still lands on the chip it made.
  const focusOn = useFocusOn();
  const shown = grants.flatMap((grant) => {
    const role = roles.find((r) => r.id === grant.role_id);
    const project = projects.find((p) => p.id === grant.project_id);
    // A grant in a project the reader cannot see is not theirs to read or change.
    if (!role || (grant.project_id !== null && !project)) return [];
    return [{ grant, role, project }];
  });
  const removed = member.status === "removed";
  const places = projects.filter((p) => !p.archived_at && administersPlace(session, p.id));
  const addsAnywhere = !removed && (places.length > 0 || administersPlace(session, null));
  // The chips drawn as controls, in order, which a removed one hands focus on through (D-1).
  const chips = removed
    ? []
    : shown.filter(({ grant }) => administersPlace(session, grant.project_id)).map((s) => s.grant);
  /**
   * Where focus goes once the chip of `gone` is: the next chip, else the one before, else Add role,
   * else the row, read from the page when it is used, never waited for, so a chip gone or drawn as
   * plain words since is passed over.
   */
  const handOff = (gone: string) => {
    const drawn = chips.filter((g) => document.getElementById(chipId(g.id)));
    const next = nextRow(chips, new Set([gone]), drawn);
    return (
      (next && document.getElementById(chipId(next.id))) ??
      document.getElementById(addRoleId(member.id)) ??
      focusRow()
    );
  };
  return (
    <ul aria-label="Roles" className="flex min-w-0 flex-wrap items-center gap-1">
      {shown.map(({ grant, role, project }) => (
        <li key={grant.id} className="min-w-0">
          {removed || !administersPlace(session, grant.project_id) ? (
            <span className="inline-flex max-w-full truncate rounded-md border px-2 py-0.5 text-xs">
              {chipLabel(role.name, project?.name)}
            </span>
          ) : (
            <RoleChip
              member={member}
              you={you}
              grant={grant}
              role={role}
              project={project}
              roles={roles}
              held={heldIn(grants, grant.project_id)}
              focusRow={focusRow}
              handOff={() => handOff(grant.id)}
              focusOn={focusOn}
            />
          )}
        </li>
      ))}
      {shown.length === 0 && <li className="text-muted-foreground">No roles</li>}
      {addsAnywhere && (
        <li>
          <AddRole
            member={member}
            grants={grants}
            roles={roles}
            places={places}
            anywhere={administersPlace(session, null)}
            focusOn={focusOn}
          />
        </li>
      )}
    </ul>
  );
}

/** The roles a member holds in a place, by id. */
const heldIn = (grants: Grant[], projectId: string | null) =>
  grants.filter((g) => g.project_id === projectId && g.revoked_at === null).map((g) => g.role_id);

/** The chip's look: quiet at rest, its border marking it a control. */
const chip =
  "inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-md border px-2 text-xs font-normal pointer-coarse:h-11 max-md:text-sm";

/** One grant's chip and its popover. */
function RoleChip({
  member,
  you,
  grant,
  role,
  project,
  roles,
  held,
  focusRow,
  handOff,
  focusOn,
}: {
  member: Member;
  you: boolean;
  grant: Grant;
  role: Role;
  project: Project | undefined;
  roles: Role[];
  /** The roles the member holds in this place, this one among them. */
  held: string[];
  focusRow: () => HTMLElement | null;
  /** Where focus goes once this chip is gone: the next chip, else Add role, else the row. */
  handOff: () => HTMLElement | null;
  /** Focuses a chip by its id once the list draws it. */
  focusOn: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  /** Closes the sheet as a write answers, then says what the toast says. */
  const closedThen = <T,>(toast: T): T => {
    setOpen(false);
    return toast;
  };
  const [confirming, setConfirming] = useState(false);
  // A change that would take the reader's own administration away, asked first (review B2).
  const [demoting, setDemoting] = useState<Role>();
  const offline = useOfflineReason();
  const invalidates = keys.administration();
  const line = grantLine(role.name, project?.name);
  const nameOf = (roleId: string) => roles.find((r) => r.id === roleId)?.name ?? "another role";
  const change = useUndoableWrite("change-role", {
    invalidates,
    // Closed as the server answers, before the list is read again and the chip goes with its
    // sheet, so the sheet's history entry is stepped off first (review R3-S1).
    undo: (_input, output) =>
      closedThen({
        title: `${member.display_name} is now ${grantLine(nameOf(output.role_id), project?.name)}`,
        // Inside the server's hold of the re-routing it sets off (`UNDO_HOLD_MS`; eow-c I4).
        deadline: UNDO_DEADLINE_MS,
        // The change made the grant: changed back. It made none, the member already holding the
        // role: the old role granted again, so the grant they held stays (review B1).
        revert: async (send) => {
          const back = output.added
            ? await send("change-role", {
                role_grant_id: output.id,
                role_id: grant.role_id,
                reason: UNDO_CHANGE,
              })
            : await send("grant-role", {
                member_id: member.id,
                role_id: grant.role_id,
                project_id: grant.project_id,
                reason: UNDO_CHANGE,
              });
          focusOn(chipId(back.id));
        },
      }),
  });
  const changeOwn = useWrite("change-role", {
    invalidates,
    onSuccess: (output) =>
      say(
        `You are now ${grantLine(nameOf(output.role_id), project?.name)}. Someone who manages members can change it back.`,
      ),
  });
  // The reader's own administration comes back only from someone else, so its revoke has no Undo.
  const own = you && administersWith(role, grant.project_id);
  const revoke = useUndoableWrite("revoke-role", {
    invalidates,
    undo: () =>
      closedThen({
        title: `Revoked ${line} from ${member.display_name}`,
        deadline: UNDO_DEADLINE_MS,
        revert: async (send) => {
          const back = await send("grant-role", {
            member_id: member.id,
            role_id: grant.role_id,
            project_id: grant.project_id,
            reason: UNDO_REVOKE,
          });
          focusOn(chipId(back.id));
        },
      }),
  });
  const revokeOwn = useWrite("revoke-role", {
    invalidates,
    onSuccess: () =>
      say(`Revoked ${line} from you. Someone who manages members can grant it again.`),
  });
  const pending = change.isPending || revoke.isPending;
  const [picked, setPicked] = useState<string>();
  const close = (next: boolean) => {
    if (next || !pending) setOpen(next);
    if (!next && !pending) {
      change.reset();
      revoke.reset();
    }
  };
  const pick = (roleId: string) => {
    if (pending || offline) return;
    if (roleId === grant.role_id) return close(false);
    const to = roles.find((r) => r.id === roleId);
    if (own && to && !administersWith(to, grant.project_id)) {
      setOpen(false);
      setDemoting(to);
      return;
    }
    setPicked(roleId);
    change.mutateAsync({ role_grant_id: grant.id, role_id: roleId }).then(
      (made) => {
        setOpen(false);
        focusOn(chipId(made.id));
      },
      () => {},
    );
  };
  const removeRole = () => {
    if (pending || offline) return;
    if (own) {
      setOpen(false);
      setConfirming(true);
      return;
    }
    setPicked("remove");
    revoke.mutateAsync({ role_grant_id: grant.id }).then(
      () => {
        setOpen(false);
        // Answered, the list is drawn again without the chip: focus goes on to the next.
        focusShown(handOff());
      },
      () => {},
    );
  };
  return (
    <>
      <AnchoredLayer
        open={open}
        onOpenChange={close}
        pending={pending}
        title={project ? `Role in ${project.name}` : "Role across the organization"}
        description={member.display_name}
        // Focus on the role held, where the list is read from, as a select opens on its value.
        initialFocus={() =>
          document.querySelector<HTMLElement>(`[data-roles-of="${grant.id}"] [aria-checked="true"]`)
        }
        trigger={
          <Button
            id={chipId(grant.id)}
            variant="outline"
            size="xs"
            className={chip}
            aria-label={`${line}. Change role`}
            title={line}
          >
            <span className="truncate">{chipLabel(role.name, project?.name)}</span>
          </Button>
        }
      >
        <RoleChoices
          of={grant.id}
          roles={rolesIn(roles, grant.project_id)}
          current={grant.role_id}
          held={held}
          project={project}
          pending={pending ? picked : undefined}
          disabled={offline !== undefined}
          onPick={pick}
          after={
            <button
              type="button"
              role="menuitem"
              aria-disabled={pending || offline !== undefined || undefined}
              onClick={removeRole}
              className={cn(item, "text-destructive")}
            >
              {pending && picked === "remove" ? "Removing…" : "Remove role"}
            </button>
          }
        />
        {(change.error ?? revoke.error) && <ErrorMessage error={change.error ?? revoke.error} />}
        {offline && <p className="text-sm text-muted-foreground">{OFFLINE_REASON}</p>}
      </AnchoredLayer>
      {own && (
        <RevokeDialog
          open={confirming}
          line={line}
          pending={revokeOwn.isPending}
          error={revokeOwn.error}
          finalFocus={handOff}
          onSubmit={(reason) =>
            revokeOwn.mutateAsync({ role_grant_id: grant.id, ...(reason ? { reason } : {}) }).then(
              () => setConfirming(false),
              () => {},
            )
          }
          onCancel={() => {
            revokeOwn.reset();
            setConfirming(false);
          }}
        />
      )}
      {own && (
        <ConfirmDialog
          open={demoting !== undefined}
          title={`Change your own role to ${demoting?.name ?? "another"}?`}
          text={`You will no longer be ${line}, and you cannot change it back yourself. Someone who manages members can.`}
          action="Change role"
          pending={changeOwn.isPending}
          error={changeOwn.error}
          finalFocus={focusRow}
          onConfirm={() =>
            demoting &&
            changeOwn.mutateAsync({ role_grant_id: grant.id, role_id: demoting.id }).then(
              () => setDemoting(undefined),
              () => {},
            )
          }
          onCancel={() => {
            changeOwn.reset();
            setDemoting(undefined);
          }}
        />
      )}
    </>
  );
}

const item =
  "flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-disabled:opacity-60 pointer-coarse:min-h-11";

/**
 * A place's roles as a picker that applies on choice (CT-1): each with its one-line meaning, the
 * current one checked, those the member already holds there said and not offered (review B1),
 * the one being sent saying "Saving…" while the others wait.
 */
function RoleChoices({
  of,
  roles,
  current,
  held = [],
  project,
  pending,
  disabled,
  onPick,
  after,
}: {
  /** The grant whose roles these are, which the popover finds the role held by. */
  of?: string | undefined;
  roles: Role[];
  current?: string | undefined;
  /** The roles the member holds here already. */
  held?: string[];
  project: Project | undefined;
  /** The role being sent, while it is. */
  pending: string | undefined;
  disabled: boolean;
  onPick: (roleId: string) => void;
  after?: ReactNode;
}) {
  return (
    <div
      role="menu"
      data-roles-of={of}
      aria-label={project ? `Roles in ${project.name}` : "Roles across the organization"}
      tabIndex={-1}
      onKeyDown={moveThrough}
      className="-mx-1 flex max-h-80 min-h-0 flex-col overflow-y-auto"
    >
      {roles.map((role) => {
        const checked = role.id === current;
        const already = !checked && held.includes(role.id);
        return (
          <button
            key={role.id}
            type="button"
            role="menuitemradio"
            aria-checked={checked}
            aria-disabled={pending !== undefined || disabled || already || undefined}
            onClick={() => !already && onPick(role.id)}
            className={item}
          >
            <span className="flex w-full items-center gap-2 font-medium">
              <span className="flex-1">{role.name}</span>
              {pending === role.id ? (
                <span className="text-xs font-normal text-muted-foreground">Saving…</span>
              ) : already ? (
                <span className="text-xs font-normal text-muted-foreground">Already held</span>
              ) : (
                checked && <CheckIcon aria-hidden className="size-4" />
              )}
            </span>
            <span className="text-xs text-muted-foreground">{roleSummary(role.permissions)}</span>
          </button>
        );
      })}
      {after && <div className="mt-1 border-t pt-1">{after}</div>}
    </div>
  );
}

/**
 * "Add role": the place first, as the reader chooses it, never one chosen for them (admin
 * walkthrough 2.4), unless there is only the one; then its roles, those held there not offered;
 * picking one grants it, said in a toast whose Undo revokes it.
 */
function AddRole({
  member,
  grants,
  roles,
  places,
  anywhere,
  focusOn,
}: {
  member: Member;
  grants: Grant[];
  roles: Role[];
  places: Project[];
  anywhere: boolean;
  focusOn: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  // With one place and no other, there is nothing to choose (review N4).
  const only = places.length === 1 && !anywhere ? (places[0]?.id ?? null) : undefined;
  // The place chosen: a project's id, null for across the organization, undefined before.
  const [place, setPlace] = useState<string | null | undefined>(only);
  const [picked, setPicked] = useState<string>();
  const offline = useOfflineReason();
  const invalidates = keys.administration();
  const project = places.find((p) => p.id === place);
  const grant = useUndoableWrite("grant-role", {
    invalidates,
    undo: (input, output) => {
      // Closed as the server answers, before the list is read again (review R3-S1).
      setOpen(false);
      const name = roles.find((r) => r.id === input.role_id)?.name ?? "a role";
      const line = grantLine(name, places.find((p) => p.id === input.project_id)?.name);
      // A grant this press did not make is not this press's to take back (review B1).
      return output.added
        ? {
            title: `Granted ${line} to ${member.display_name}`,
            revert: (send) => send("revoke-role", { role_grant_id: output.id, reason: UNDO_GRANT }),
          }
        : { title: `${member.display_name} already holds ${line}` };
    },
  });
  const close = (next: boolean) => {
    if (!next && grant.isPending) return;
    setOpen(next);
    if (!next) {
      setPlace(only);
      grant.reset();
    }
  };
  const pick = (roleId: string) => {
    if (grant.isPending || offline || place === undefined) return;
    setPicked(roleId);
    grant.mutateAsync({ member_id: member.id, role_id: roleId, project_id: place }).then(
      (made) => {
        close(false);
        focusOn(chipId(made.id));
      },
      () => {},
    );
  };
  return (
    <AnchoredLayer
      open={open}
      onOpenChange={close}
      pending={grant.isPending}
      title={
        place === undefined
          ? "Add a role where?"
          : `Add a role in ${project?.name ?? "the organization"}`
      }
      description={member.display_name}
      trigger={
        <Button
          id={addRoleId(member.id)}
          variant="ghost"
          size="xs"
          // Quiet until the row is pointed at or the chip has focus, its space kept (ST-2); always
          // shown on a phone, which has no hover.
          className={cn(
            chip,
            "border-dashed text-muted-foreground md:opacity-0 md:group-hover/row:opacity-100 md:focus-visible:opacity-100 md:aria-expanded:opacity-100",
          )}
          aria-label={`Add a role to ${member.display_name}`}
        >
          <PlusIcon aria-hidden className="size-3" />
          Role
        </Button>
      }
    >
      {place === undefined ? (
        <div
          role="menu"
          aria-label="Where"
          tabIndex={-1}
          onKeyDown={moveThrough}
          className="-mx-1 flex flex-col"
        >
          {places.map((p) => (
            <button
              key={p.id}
              type="button"
              role="menuitem"
              className={item}
              onClick={() => setPlace(p.id)}
            >
              {p.name}
            </button>
          ))}
          {anywhere && (
            <button type="button" role="menuitem" className={item} onClick={() => setPlace(null)}>
              Across the organization
            </button>
          )}
        </div>
      ) : (
        <>
          {only === undefined && (
            <Button
              variant="ghost"
              size="xs"
              className="self-start"
              disabled={grant.isPending}
              onClick={() => setPlace(undefined)}
            >
              <ChevronLeftIcon aria-hidden />
              Another place
            </Button>
          )}
          <RoleChoices
            roles={rolesIn(roles, place)}
            held={heldIn(grants, place)}
            project={project}
            pending={grant.isPending ? picked : undefined}
            disabled={offline !== undefined}
            onPick={pick}
          />
        </>
      )}
      {grant.error && <ErrorMessage error={grant.error} />}
      {offline && <p className="text-sm text-muted-foreground">{OFFLINE_REASON}</p>}
    </AnchoredLayer>
  );
}
