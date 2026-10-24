import { emailStateText } from "@ofrecord/schemas/email-addresses";
import { operations } from "@ofrecord/schemas/operations";
import { Button } from "@ofrecord/ui/components/button";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { DownloadIcon, PlusIcon } from "lucide-react";
import { useRef, useState } from "react";
import { ActionsMenu } from "@/components/actions-menu";
import { CommandButton, OFFLINE_REASON } from "@/components/command-button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorMessage } from "@/components/error-message";
import { FormDialog } from "@/components/form-dialog";
import { GroupHeading, ListGroup, ListRow } from "@/components/list-rows";
import { FilterChips, FilterMenu, type ListFilter } from "@/components/list-tools";
import { openMenu, RowMenu } from "@/components/row-menu";
import { SearchField } from "@/components/search-field";
import { useListNavigation } from "@/hooks/use-list-navigation";
import type { Action } from "@/lib/actions";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import {
  formatMonth,
  lastSeenText,
  type MembersSearch,
  memberGroups,
  memberStatuses,
  memberStatusNames,
  membersShown,
  standingOf,
} from "@/lib/members";
import { mayGrant, mayRun, useSession } from "@/lib/session";
import {
  grantList,
  installationList,
  type Member,
  memberList,
  type Project,
  projectList,
  roleList,
} from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useUndoableWrite, useWrite } from "@/lib/writes";
import { GrantForm, type InviteAgain, RevokeDialog } from "./member-forms";
import { OutsideParticipants } from "./outside-participants";
import {
  SECTION_ACTION_KEY,
  SettingsLayout,
  useAskedToOpen,
  useOfflineReason,
  useSectionAction,
} from "./settings-layout";

type Grant = Output<"list-role-grants">["items"][number];
type Role = Output<"list-roles">["items"][number];

const rowId = (memberId: string) => `member-${memberId}`;
const FILTER_ID = "members-filter";
/** The reason an Undo of a revoke records, so the audit log says why the grant came back. */
const UNDONE = "Undo of the revoke a moment before.";
/** The table's columns from 768 px: who, their roles, joined, last seen, and the row's menu. */
const columns = "md:flex md:flex-nowrap md:gap-3";
const col = {
  who: "md:w-52 md:shrink-0",
  roles: "md:min-w-0 md:flex-1",
  joined: "md:w-20 md:shrink-0",
  seen: "md:w-28 md:shrink-0",
  menu: "md:w-8 md:shrink-0",
};

/** A grant as its line says it: "Approver in Purchasing", "Admin across the organization". */
const grantLine = (grant: Grant, roles: Role[], projects: Project[]) => {
  const role = roles.find((r) => r.id === grant.role_id)?.name;
  const project = projects.find((p) => p.id === grant.project_id)?.name;
  // A grant in a project the reader cannot see is not theirs to read or revoke.
  if (!role || (grant.project_id !== null && !project)) return undefined;
  return project ? `${role} in ${project}` : `${role} across the organization`;
};

/**
 * Whether a role carries the power to grant it back: managing members, the organization, or a
 * project. The reader's own grant of one is revoked with no Undo, which could not succeed.
 */
const administersWith = (role: Role | undefined) =>
  !!role?.permissions.some(
    (p) => p === "org.members.manage" || p === "org.manage" || p === "project.manage",
  );

/**
 * The organization's members as Linear's Members table (docs/client-architecture.md, Settings;
 * wave 7, SA-1 and SA-2): search by name or email and a status filter, the members grouped Active,
 * Invited, and Removed, each with their roles, when they joined, and when they were last seen, and
 * the Apps after them. Every act on a member is in its row's menu: a right press, Shift with F10,
 * Enter on the row, or its "..." control. Invite and Export CSV are in the header.
 */
export function MembersPage() {
  const session = useSession();
  const members = useSuspenseQuery(memberList).data.items;
  const roles = [...useSuspenseQuery(roleList).data.items].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const grants = useSuspenseQuery(grantList).data.items;
  const projects = useSuspenseQuery(projectList).data.items;
  const search = useSearch({ strict: false }) as MembersSearch;
  const navigate = useNavigate();
  const setSearch = (
    next: { q?: string | undefined; status?: MembersSearch["status"] | undefined },
    replace = false,
  ) =>
    void navigate({
      to: ".",
      search: (was: MembersSearch) => {
        const merged = { ...was, ...next };
        return Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== undefined));
      },
      replace,
    } as Parameters<typeof navigate>[0]);
  const shown = membersShown(members, search);
  const groups = memberGroups(shown);
  const grantsHere = mayGrant(session);
  // When others were last seen is for who manages members alone, as the server answers it.
  const seesLastSeen = session.permissions.organization.includes("org.members.manage");
  const [inviting, setInviting] = useAskedToOpen(grantsHere, "invite");
  const [again, setAgain] = useState<InviteAgain>();
  // The member an invitation made, whose row takes focus as the dialog closes; else Invite.
  const landed = useRef<string | null>(null);
  const inviteButton = useRef<HTMLButtonElement>(null);
  const landing = () => {
    const id = landed.current;
    landed.current = null;
    const row = id && (document.getElementById(rowId(id))?.firstElementChild as HTMLElement | null);
    return row || inviteButton.current;
  };
  const openInvite = (prefill?: InviteAgain) => {
    setAgain(prefill);
    setInviting(true);
  };
  useSectionAction("Members", grantsHere, () => openInvite());
  const closeInvite = () => {
    setInviting(false);
    setAgain(undefined);
  };
  const [focusing, setFocusing] = useState<string>();
  const ids = groups.flatMap((g) => g.members.map((m) => m.id));
  const { itemProps } = useListNavigation(
    ids,
    // Enter opens the row's menu, never a control in the row (SA-1).
    (id) => openMenu(document.getElementById(rowId(id))),
    false,
    { primary: true, ...(focusing ? { at: focusing } : {}) },
  );
  const focusOn = (id: string) => {
    setFocusing(id);
    requestAnimationFrame(() =>
      (document.getElementById(rowId(id))?.firstElementChild as HTMLElement | null)?.focus(),
    );
  };
  const statusFilter: ListFilter<"status">[] = [
    {
      key: "status",
      name: "Status",
      values: memberStatuses.map((s) => ({ value: s, label: memberStatusNames[s] })),
    },
  ];

  return (
    <SettingsLayout
      section="Members"
      actions={
        <>
          {mayRun(session, "export-members") && <ExportButton search={search} />}
          {grantsHere && (
            // A layer over the list (review S8), Invite its trigger, which says it is open.
            <FormDialog
              open={inviting}
              onOpenChange={(open) => (open ? openInvite() : closeInvite())}
              title="Invite people"
              finalFocus={landing}
              trigger={
                <Button
                  ref={inviteButton}
                  variant="outline"
                  touch
                  aria-keyshortcuts={SECTION_ACTION_KEY.aria}
                >
                  <PlusIcon aria-hidden />
                  Invite
                </Button>
              }
            >
              <GrantForm
                key={again?.email ?? "new"}
                roles={roles}
                projects={projects}
                again={again}
                onDone={(id) => {
                  landed.current = id;
                  setInviting(false);
                  setAgain(undefined);
                  focusOn(id);
                }}
              />
            </FormDialog>
          )}
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <SearchField
          label="Search members"
          value={search.q}
          onChange={(q, replace) => setSearch({ q }, replace)}
        />
        <FilterMenu
          id={FILTER_ID}
          filters={statusFilter}
          chosenOf={() => search.status}
          set={(_, status) => setSearch({ status: status as MembersSearch["status"] })}
          clear={() => setSearch({ status: undefined })}
          any={search.status !== undefined}
        />
        <FilterChips
          filters={statusFilter}
          chosenOf={() => search.status}
          set={(_, status) => setSearch({ status: status as MembersSearch["status"] })}
          filterId={FILTER_ID}
        />
      </div>
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No members match.{" "}
          <Button
            variant="link"
            className="h-auto p-0"
            onClick={() => setSearch({ q: undefined, status: undefined })}
          >
            Clear search and filters
          </Button>
        </p>
      ) : (
        <div className="flex flex-col">
          <div
            aria-hidden
            className={`-mx-3 hidden px-3 pb-1 text-xs text-muted-foreground ${columns}`}
          >
            <span className={col.who}>Name</span>
            <span className={col.roles}>Roles</span>
            <span className={col.joined}>Joined</span>
            {seesLastSeen && <span className={col.seen}>Last seen</span>}
            <span className={col.menu} />
          </div>
          {groups.map((group) => (
            <section key={group.status} aria-label={memberStatusNames[group.status]}>
              <GroupHeading
                name={memberStatusNames[group.status]}
                count={group.members.length}
                layout="plain"
              />
              <ListGroup name={`${memberStatusNames[group.status]} members`} layout="plain">
                {group.members.map((member) => (
                  <MemberRow
                    key={member.id}
                    member={member}
                    you={member.actor_id === session.actor.id}
                    seesLastSeen={seesLastSeen}
                    mayGrant={grantsHere}
                    mayRemove={mayRun(session, "remove-member")}
                    grants={grants.filter((g) => g.member_id === member.id)}
                    roles={roles}
                    projects={projects}
                    onInviteAgain={() =>
                      openInvite({ email: member.email, name: member.display_name })
                    }
                    onDone={(gone) => {
                      const next = gone
                        ? (ids[ids.indexOf(member.id) + 1] ?? ids[ids.indexOf(member.id) - 1])
                        : member.id;
                      if (next) focusOn(next);
                    }}
                    item={itemProps(member.id)}
                  />
                ))}
              </ListGroup>
            </section>
          ))}
          {mayRun(session, "install-app") && <AppMembers />}
        </div>
      )}
      <OutsideParticipants
        q={search.q}
        status={search.status}
        project={projects.find((p) => !p.archived_at)}
      />
    </SettingsLayout>
  );
}

/** Export CSV: the table as filtered, as a file, recorded in the audit log by the server. */
function ExportButton({ search }: { search: MembersSearch }) {
  const offline = useOfflineReason();
  const write = useWrite("export-members", { invalidates: [] });
  return (
    <>
      <CommandButton
        variant="ghost"
        touch
        pending={write.isPending}
        aria-describedby={offline}
        onClick={() =>
          write
            .mutateAsync({
              ...(search.q ? { q: search.q } : {}),
              ...(search.status ? { status: search.status } : {}),
            })
            .then((made) => {
              const link = document.createElement("a");
              link.href = URL.createObjectURL(new Blob([made.csv], { type: "text/csv" }));
              link.download = made.filename;
              link.click();
              URL.revokeObjectURL(link.href);
              say(`Exported ${made.count} ${made.count === 1 ? "member" : "members"}`);
            })
            .catch(() => {})
        }
      >
        <DownloadIcon aria-hidden />
        <span className="max-md:sr-only">Export CSV</span>
      </CommandButton>
      {write.error && <ErrorMessage error={write.error} />}
    </>
  );
}

/** The Apps installed, after the people, as Linear lists applications among its members. */
function AppMembers() {
  const apps = (useQuery(installationList).data?.items ?? []).filter((a) => a.status === "active");
  if (apps.length === 0) return null;
  return (
    <section aria-label="Apps">
      <GroupHeading name="Apps" count={apps.length} layout="plain" />
      <ListGroup name="Apps" layout="plain">
        {apps.map((app) => (
          <li key={app.id}>
            <ListRow
              layout="plain"
              render={
                <Link to="/settings/apps/$installationId" params={{ installationId: app.id }} />
              }
              className={`${columns} items-center`}
            >
              <span className={`min-w-0 truncate font-medium ${col.who}`}>{app.name}</span>
              <span className={`text-muted-foreground ${col.roles}`}>App</span>
              <span className={`text-muted-foreground ${col.joined}`}>
                {formatMonth(app.installed_at)}
              </span>
            </ListRow>
          </li>
        ))}
      </ListGroup>
    </section>
  );
}

/** What a member's row offers, given who reads it. */
interface MemberActionsOf {
  member: Member;
  mayGrant: boolean;
  mayRemove: boolean;
  lines: { grant: Grant; line: string }[];
  offline: boolean;
  pending: boolean;
}
/** What each of a member's acts does. */
interface MemberActs {
  grant: () => void;
  /** Opens the revoke under the row: its optional reason, and for the reader's own administration, why it asks. */
  revoke: (grant: Grant) => unknown;
  resend: () => unknown;
  inviteAgain: () => void;
  remove: () => void;
}

const rowAction = (id: string, label: string, run: () => unknown, more: Partial<Action> = {}) =>
  ({ id, label, scope: "row", kind: "focus", opens: true, run, ...more }) satisfies Action;

/**
 * A member's menu (SA-1, SA-2): Grant a role, each grant's Revoke (a write, disabled offline, or a
 * confirmation for the reader's own administration), Resend invitation, Invite again, and Remove or
 * Cancel invitation last.
 */
function memberActions(of: MemberActionsOf, acts: MemberActs): Action[] {
  const { member, offline } = of;
  const grants = of.mayGrant ? grantActions(of, acts) : [];
  const invitation =
    of.mayGrant && member.status === "invited"
      ? [
          rowAction("resend", "Resend invitation", acts.resend, {
            kind: "soft",
            opens: false,
            enabled: !offline && of.lines.length > 0,
            disabledReason: offline ? OFFLINE_REASON : "Grant a role first.",
          }),
        ]
      : [];
  const again =
    of.mayGrant && member.status === "removed"
      ? [rowAction("invite-again", "Invite again", acts.inviteAgain)]
      : [];
  const remove =
    of.mayRemove && member.status !== "removed"
      ? [
          rowAction(
            "remove",
            member.status === "invited" ? "Cancel invitation" : "Remove",
            acts.remove,
            { destructive: true },
          ),
        ]
      : [];
  return [...grants, ...invitation, ...again, ...remove];
}

/** Grant a role, for a member not removed, then each grant's Revoke. */
function grantActions(of: MemberActionsOf, acts: MemberActs): Action[] {
  const grant =
    of.member.status === "removed" ? [] : [rowAction("grant-role", "Grant a role", acts.grant)];
  return [
    ...grant,
    ...of.lines.map(({ grant, line }) =>
      rowAction(`revoke-${grant.id}`, `Revoke ${line}`, () => acts.revoke(grant), {
        enabled: !of.offline && !of.pending,
        disabledReason: of.offline ? OFFLINE_REASON : "Revoking.",
      }),
    ),
  ];
}

/**
 * A member's revokes (SA-1): another's is said in a toast whose Undo grants the same role in the
 * same place again, with why, then puts focus back on the row; the reader's own administration has
 * no Undo, since they could not grant it back, and says how it comes back.
 */
function useMemberRevokes(member: Member, grants: Grant[], roles: Role[], projects: Project[]) {
  const invalidates = keys.administration();
  const focusRow = () =>
    (document.getElementById(rowId(member.id))?.firstElementChild as HTMLElement | null)?.focus();
  const revoke = useUndoableWrite("revoke-role", {
    invalidates,
    undo: (input) => {
      const grant = grants.find((g) => g.id === input.role_grant_id);
      const line = grant && grantLine(grant, roles, projects);
      return grant
        ? {
            title: `Revoked ${line} from ${member.display_name}`,
            // Granted again in the same place, with why, then focus back on the member's row.
            revert: async (send) => {
              await send("grant-role", {
                member_id: member.id,
                role_id: grant.role_id,
                project_id: grant.project_id,
                reason: UNDONE,
              });
              focusRow();
            },
          }
        : undefined;
    },
  });
  // The reader's own administration: no Undo, since they could not grant it back.
  const revokeOwn = useWrite("revoke-role", {
    invalidates,
    onSuccess: (_output, input) => {
      const grant = grants.find((g) => g.id === input.role_grant_id);
      say(
        `Revoked ${grant ? grantLine(grant, roles, projects) : "the role"} from you. Someone who manages members can grant it again.`,
      );
    },
  });
  return { revoke, revokeOwn };
}

/** A row's action as its "..." control offers it, a disabled one with why. */
const menuItem = (a: Action) => ({
  label: a.label,
  run: () => void a.run(),
  disabledReason: a.enabled === false ? a.disabledReason : undefined,
  ...(a.opens ? { opens: true } : {}),
  ...(a.destructive ? { destructive: true } : {}),
});

/** Who a member is: name, "(you)", email, a failing address, and their standing. */
function MemberWho({ member, you }: { member: Member; you: boolean }) {
  const standing = standingOf(member);
  return (
    <div className={`flex min-w-0 basis-full flex-col max-md:pr-10 md:basis-auto ${col.who}`}>
      <span className="truncate font-medium">
        {member.display_name}
        {you && <span className="font-normal text-muted-foreground"> (you)</span>}
      </span>
      <span className="truncate text-muted-foreground">{member.email}</span>
      {member.email_state && (
        <span className="text-destructive">{emailStateText[member.email_state]}</span>
      )}
      {standing && <span className="text-muted-foreground">{standing}</span>}
    </div>
  );
}

type RowMode = "idle" | "granting" | "removing" | { revoking: Grant };

/**
 * One member: name and email, standing, roles, joined, and last seen. Its acts are in its menu:
 * Grant a role, Revoke each grant (a soft write said in a toast with Undo, which grants it again;
 * the reader's own organization-wide administration confirms first, since once gone they could not
 * undo it), Resend or Cancel an invitation, Invite again a removed member, and Remove, confirmed.
 */
function MemberRow({
  member,
  you,
  seesLastSeen,
  mayGrant,
  mayRemove,
  grants,
  roles,
  projects,
  onInviteAgain,
  onDone,
  item,
}: {
  member: Member;
  you: boolean;
  seesLastSeen: boolean;
  mayGrant: boolean;
  mayRemove: boolean;
  grants: Grant[];
  roles: Role[];
  projects: Project[];
  onInviteAgain: () => void;
  /** Moves focus to the row, or to its neighbour when the member is `gone`. */
  onDone: (gone?: boolean) => void;
  item: ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
}) {
  const offline = useOfflineReason();
  const [mode, setMode] = useState<RowMode>("idle");
  const invalidates = keys.administration();
  const remove = useWrite("remove-member", { invalidates });
  const resend = useWrite("invite-member", { invalidates });
  const { revoke, revokeOwn } = useMemberRevokes(member, grants, roles, projects);
  const settle = () => {
    setMode("idle");
    onDone();
  };
  // A layer opened from the row's menu hands focus back to the row, whose menu is gone.
  const backToRow = () =>
    document.getElementById(rowId(member.id))?.firstElementChild as HTMLElement | null;
  const lines = grants.flatMap((g) => {
    const line = grantLine(g, roles, projects);
    return line ? [{ grant: g, line }] : [];
  });
  const ownAdministration = (grant: Grant) =>
    you && administersWith(roles.find((r) => r.id === grant.role_id));
  const sendRevoke = (grant: Grant, reason: string) =>
    (ownAdministration(grant) ? revokeOwn : revoke)
      .mutateAsync({ role_grant_id: grant.id, ...(reason ? { reason } : {}) })
      .then(
        () => {
          setMode("idle");
          onDone();
        },
        () => {},
      );
  const actions = memberActions(
    {
      member,
      mayGrant,
      mayRemove,
      lines,
      offline: offline !== undefined,
      pending: revoke.isPending,
    },
    {
      grant: () => setMode("granting"),
      revoke: (grant) => setMode({ revoking: grant }),
      resend: () =>
        resend
          .mutateAsync({
            email: member.email,
            display_name: member.display_name,
            grants: grants.map((g) => ({ role_id: g.role_id, project_id: g.project_id })),
          })
          .then(
            () => say(`Invitation sent again to ${member.email}`),
            () => {},
          ),
      inviteAgain: onInviteAgain,
      remove: () => setMode("removing"),
    },
  );
  const standing = standingOf(member);
  const error = resend.error;
  return (
    <RowMenu
      label={member.display_name}
      actions={actions}
      render={<li id={rowId(member.id)} className="group/row flex flex-col" />}
    >
      <ListRow
        layout="plain"
        {...item}
        aria-label={[member.display_name, member.email, standing].filter(Boolean).join(", ")}
        className={`flex-wrap items-start gap-1 ${columns} ${member.status === "removed" ? "text-muted-foreground" : ""}`}
      >
        <MemberWho member={member} you={you} />
        <ul aria-label="Roles" className={`flex min-w-0 flex-1 flex-col ${col.roles}`}>
          {lines.map(({ grant, line }) => (
            <li key={grant.id} className="truncate" title={line}>
              {line}
            </li>
          ))}
          {lines.length === 0 && <li className="text-muted-foreground">No roles</li>}
        </ul>
        <span className={`text-muted-foreground max-md:hidden ${col.joined}`}>
          <span className="sr-only">Joined </span>
          {member.joined_at ? formatMonth(member.joined_at) : "Not yet"}
        </span>
        {seesLastSeen && (
          <span className={`text-muted-foreground max-md:hidden ${col.seen}`}>
            <span className="sr-only">Last seen </span>
            {lastSeenText(member)}
          </span>
        )}
        {actions.length > 0 && (
          <ActionsMenu
            label={`Actions for ${member.display_name}`}
            onRow
            menuClassName="min-w-72"
            className="max-md:absolute max-md:top-1 max-md:right-1 md:shrink-0"
            actions={actions.map(menuItem)}
          />
        )}
      </ListRow>
      <span className="sr-only" aria-live="polite">
        {revoke.isPending ? "Revoking" : ""}
      </span>
      {error && (
        <div className="px-3 pb-2">
          <ErrorMessage error={error} />
        </div>
      )}
      {mayGrant && (
        // Opened from the row's menu: focus goes back to the row as it closes (review S8).
        <FormDialog
          open={mode === "granting"}
          onOpenChange={(open) => !open && setMode("idle")}
          title={`Grant a role to ${member.display_name}`}
          finalFocus={backToRow}
        >
          <GrantForm member={member} roles={roles} projects={projects} onDone={settle} />
        </FormDialog>
      )}
      <RevokeDialog
        open={typeof mode === "object"}
        line={
          typeof mode === "object" ? (grantLine(mode.revoking, roles, projects) ?? "role") : "role"
        }
        own={typeof mode === "object" && ownAdministration(mode.revoking)}
        pending={revoke.isPending || revokeOwn.isPending}
        error={revoke.error ?? revokeOwn.error}
        finalFocus={backToRow}
        onSubmit={(reason) => typeof mode === "object" && void sendRevoke(mode.revoking, reason)}
        onCancel={() => {
          revoke.reset();
          revokeOwn.reset();
          setMode("idle");
        }}
      />
      <ConfirmDialog
        open={mode === "removing"}
        title={
          member.status === "invited"
            ? `Cancel the invitation of ${member.display_name}?`
            : `Remove ${member.display_name}?`
        }
        text={operations["remove-member"].confirmation}
        action={member.status === "invited" ? "Cancel invitation" : "Remove member"}
        pending={remove.isPending}
        error={remove.error}
        describedBy={offline}
        finalFocus={backToRow}
        onConfirm={() =>
          remove.mutateAsync({ member_id: member.id }).then(
            () => {
              setMode("idle");
              onDone(true);
            },
            () => {},
          )
        }
        onCancel={() => {
          remove.reset();
          setMode("idle");
        }}
      />
    </RowMenu>
  );
}
