import { emailStateText } from "@ofrecord/schemas/email-addresses";
import { operations } from "@ofrecord/schemas/operations";
import { Button } from "@ofrecord/ui/components/button";
import { queryOptions, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouter, useRouterState, useSearch } from "@tanstack/react-router";
import { DownloadIcon, PlusIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ActionsMenu } from "@/components/actions-menu";
import { CommandButton, OFFLINE_REASON } from "@/components/command-button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorMessage } from "@/components/error-message";
import { FormDialog } from "@/components/form-dialog";
import { GroupHeading, ListGroup, ListRow, rowStandard } from "@/components/list-rows";
import { FilterChips, FilterMenu, type ListFilter } from "@/components/list-tools";
import { openMenu, RowMenu } from "@/components/row-menu";
import { SearchField } from "@/components/search-field";
import { useListNavigation } from "@/hooks/use-list-navigation";
import type { Action } from "@/lib/actions";
import { apiFetch, type Output } from "@/lib/api";
import { focusShown, useFocusOn } from "@/lib/focus";
import { counted, formatMonth } from "@/lib/format";
import { keys } from "@/lib/keys";
import type { FinalFocus } from "@/lib/layer-focus";
import {
  lastSeenText,
  type MembersSearch,
  memberGroups,
  memberStatuses,
  memberStatusNames,
  membersShown,
  standingOf,
} from "@/lib/members";
import { nextRow } from "@/lib/next-row";
import { sortedByName } from "@/lib/order";
import { saveText } from "@/lib/save-file";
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
import { useWrite } from "@/lib/writes";
import { type InviteAgain, InviteForm } from "./invite-form";
import { OutsideParticipants } from "./outside-participants";
import { addRoleId, administersPlace, chipId, grantLine, RoleChips } from "./role-chips";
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
/** A member's line in their row, which the keys move through and focus returns to. */
const lineOf = (memberId: string) => `member-${memberId}-line`;
const FILTER_ID = "members-filter";
/** The table's columns from 768 px: who, their roles, joined, last seen, and the row's menu. */
const columns = "md:flex md:flex-nowrap md:gap-3";
const col = {
  who: "md:w-52 md:shrink-0",
  roles: "md:min-w-0 md:flex-1",
  joined: "md:w-20 md:shrink-0",
  seen: "md:w-28 md:shrink-0",
  menu: "md:w-8 md:shrink-0",
};

/**
 * The organization's members as Linear's Members table (docs/client/settings.md, Settings;
 * wave 7, SA-1 and SA-2): search by name or email and a status filter, the members grouped Active,
 * Invited, and Removed, each with their roles, when they joined, and when they were last seen, and
 * the Apps after them. Every act on a member is in its row's menu: a right press, Shift with F10,
 * Enter on the row, or its "..." control. Invite and Export CSV are in the header.
 */
export function MembersPage() {
  const session = useSession();
  const members = useSuspenseQuery(memberList).data.items;
  const roles = sortedByName(useSuspenseQuery(roleList).data.items);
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
  // Focus by id once the page draws it: a member's line after a change.
  const focusWhenShown = useFocusOn();
  const focusOn = (id: string) => {
    setFocusing(id);
    focusWhenShown(lineOf(id));
  };
  // A member removed here, or on their own page (`removed`, as it sends them back), and the rows
  // shown when they were: their row takes focus once it is drawn anew under Removed, as Apps'
  // Uninstalled does; where the list shown leaves them out, the next row does, else the filter (D-1).
  const sentBack = useRouterState({ select: (s) => s.location.state.removed });
  const { history } = useRouter();
  const [moved, setMoved] = useState<{ id: string; before: string[] } | undefined>(
    sentBack ? { id: sentBack, before: [] } : undefined,
  );
  const land = useEffectEvent((at: { id: string; before: string[] }, listed: Member[]) => {
    if (listed.find((m) => m.id === at.id)?.status !== "removed") return;
    setMoved(undefined);
    // Spent once landed: a reload of the entry, or Back to it, opens the list as any other.
    const { href, state } = history.location;
    if (state.removed) history.replace(href, { ...state, removed: undefined });
    if (ids.includes(at.id)) return focusOn(at.id);
    const asRows = (list: string[]) => list.map((id) => ({ id }));
    const next = nextRow(asRows(at.before), new Set([at.id]), asRows(ids));
    if (next) focusOn(next.id);
    else focusShown(document.getElementById(FILTER_ID));
  });
  useEffect(() => {
    if (moved) land(moved, members);
  }, [moved, members]);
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
              <InviteForm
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
                      if (gone) setMoved({ id: member.id, before: ids });
                      else focusOn(member.id);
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
        write={write}
        showError={false}
        aria-describedby={offline}
        onClick={() =>
          write
            .mutateAsync({
              ...(search.q ? { q: search.q } : {}),
              ...(search.status ? { status: search.status } : {}),
            })
            .then((made) => {
              saveText(made.filename, made.csv);
              say(`Exported ${counted(made.count, "member")}`);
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
  granted: boolean;
  offline: boolean;
  /** Each grant the reader may change, by its chip and its line ("Approver in Purchasing"). */
  changeable: { id: string; line: string }[];
}
/** What each of a member's acts does. */
interface MemberActs {
  open: () => void;
  addRole: () => void;
  resend: () => unknown;
  inviteAgain: () => void;
  remove: () => void;
}

const rowAction = (id: string, label: string, run: () => unknown, more: Partial<Action> = {}) =>
  ({ id, label, scope: "row", kind: "focus", opens: true, run, ...more }) satisfies Action;

/**
 * A member's menu: Open their page, Add a role (the row's role chips change and remove each one,
 * admin walkthrough 3.1), Resend invitation, Invite again, and Remove or Cancel invitation last.
 */
function memberActions(of: MemberActionsOf, acts: MemberActs): Action[] {
  const { member, offline } = of;
  const open = [rowAction("open", "Open", acts.open, { kind: "navigate", opens: false })];
  const add =
    of.mayGrant && member.status !== "removed"
      ? [
          // Each chip's popover from the menu and the palette too, so no act is behind a pointer
          // alone (interaction standard CT-8; review S11).
          ...of.changeable.map(({ id, line }) =>
            rowAction(`change-${id}`, `Change ${line}…`, () =>
              document.getElementById(chipId(id))?.click(),
            ),
          ),
          rowAction("add-role", "Add a role…", acts.addRole),
        ]
      : [];
  const invitation =
    of.mayGrant && member.status === "invited"
      ? [
          rowAction("resend", "Resend invitation", acts.resend, {
            kind: "soft",
            opens: false,
            enabled: !offline && of.granted,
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
  return [...open, ...add, ...invitation, ...again, ...remove];
}

/** A row's action as its "..." control offers it, a disabled one with why. */
const menuItem = (a: Action) => ({
  label: a.label,
  run: () => void a.run(),
  disabledReason: a.enabled === false ? a.disabledReason : undefined,
  ...(a.opens ? { opens: true } : {}),
  ...(a.destructive ? { destructive: true } : {}),
});

/** Who a member is: name (their page), "(you)", email, a failing address, and their standing. */
function MemberWho({ member, you }: { member: Member; you: boolean }) {
  const standing = standingOf(member);
  return (
    <div className={`flex min-w-0 basis-full flex-col max-md:pr-10 md:basis-auto ${col.who}`}>
      <span data-row-title className={`truncate ${rowStandard.title}`}>
        <Link
          to="/settings/members/$memberId"
          params={{ memberId: member.id }}
          tabIndex={-1}
          className="hover:underline"
        >
          {member.display_name}
        </Link>
        {you && <span className="font-normal text-muted-foreground"> (you)</span>}
      </span>
      <span className={`truncate ${rowStandard.meta}`}>{member.email}</span>
      {member.email_state && (
        <span className="text-xs leading-4 text-destructive">
          {emailStateText[member.email_state]}
        </span>
      )}
      {standing && <span className={rowStandard.meta}>{standing}</span>}
    </div>
  );
}

/**
 * One member and, to who manages members, what removing them would change (`get-member`), read
 * afresh each time a removal is asked, since the cases waiting on them move.
 */
const memberRemoval = (memberId: string) =>
  queryOptions({
    queryKey: keys.memberRemoval(memberId),
    queryFn: ({ signal }) => apiFetch("get-member", { member_id: memberId }, { signal }),
    staleTime: 0,
    gcTime: 0,
  });

/**
 * Removing a member, asked first in a dialog over the page with what it changes, read as it opens
 * (`get-member`): the cases waiting on them that move or wait on no one, and what it turns off
 * (admin walkthrough 3.5), as GitHub's removal names what is lost. The act waits for the sentence,
 * so it is never pressed on a consequence not shown (interaction standard EF-1). Removed, a toast
 * says so and focus goes to their row under Removed.
 */
export function RemoveMember({
  member,
  open,
  onClose,
  onRemoved,
  finalFocus,
}: {
  member: Member;
  open: boolean;
  onClose: () => void;
  onRemoved: () => void;
  finalFocus?: FinalFocus | undefined;
}) {
  const offline = useOfflineReason();
  const remove = useWrite("remove-member", { invalidates: keys.administration() });
  const invited = member.status === "invited";
  const preview = useQuery({ ...memberRemoval(member.id), enabled: open && !invited });
  const sentence = invited
    ? "They are not invited any more, and the link in their email no longer signs them in."
    : (preview.data?.removing?.confirmation ??
      (preview.error ? operations["remove-member"].confirmation : "Checking what this changes…"));
  const ready = invited || preview.data !== undefined || preview.error !== null;
  return (
    <ConfirmDialog
      open={open}
      title={
        invited
          ? `Cancel the invitation of ${member.display_name}?`
          : `Remove ${member.display_name}?`
      }
      text={<span aria-live="polite">{sentence}</span>}
      action={invited ? "Cancel invitation" : "Remove member"}
      pending={remove.isPending}
      error={remove.error}
      describedBy={offline}
      disabled={!ready}
      finalFocus={finalFocus}
      onConfirm={() =>
        remove.mutateAsync({ member_id: member.id }).then(
          () => {
            say(
              invited
                ? `Cancelled the invitation of ${member.display_name}`
                : `Removed ${member.display_name}`,
            );
            onRemoved();
          },
          () => {},
        )
      }
      onCancel={() => {
        remove.reset();
        onClose();
      }}
    />
  );
}

type RowMode = "idle" | "removing";

/**
 * One member: name and email, standing, roles as chips that change and remove each one in place
 * (`RoleChips`), joined, and last seen. Its menu: Open, Add a role, Resend or Cancel an
 * invitation, Invite again a removed member, and Remove, which says first what it changes.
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
  /** Moves focus to the row, or, when the member was removed, to the Removed group. */
  onDone: (gone?: boolean) => void;
  item: ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
}) {
  const session = useSession();
  const offline = useOfflineReason();
  const navigate = useNavigate();
  const [mode, setMode] = useState<RowMode>("idle");
  const resend = useWrite("invite-member", { invalidates: keys.administration() });
  // A layer opened from the row's menu hands focus back to the row, whose menu is gone.
  const backToRow = () =>
    document.getElementById(rowId(member.id))?.firstElementChild as HTMLElement | null;
  const actions = memberActions(
    {
      member,
      mayGrant,
      mayRemove,
      granted: grants.length > 0,
      offline: offline !== undefined,
      changeable:
        member.status === "removed"
          ? []
          : grants.flatMap((g) => {
              const role = roles.find((r) => r.id === g.role_id)?.name;
              const project = projects.find((p) => p.id === g.project_id);
              if (!role || (g.project_id !== null && !project)) return [];
              if (!administersPlace(session, g.project_id)) return [];
              return [{ id: g.id, line: grantLine(role, project?.name) }];
            }),
    },
    {
      open: () =>
        void navigate({ to: "/settings/members/$memberId", params: { memberId: member.id } }),
      addRole: () => document.getElementById(addRoleId(member.id))?.click(),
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
  return (
    <RowMenu
      label={member.display_name}
      actions={actions}
      render={<li id={rowId(member.id)} className="group/row flex flex-col" />}
    >
      <ListRow
        id={lineOf(member.id)}
        layout="plain"
        {...item}
        aria-label={[member.display_name, member.email, standing].filter(Boolean).join(", ")}
        // The row standard's two lines (VS-1a); role chips, controls of 24 px, sit within them and
        // add their own rows where a member holds more than a line of them.
        className={`flex-wrap items-start gap-1 ${columns} ${rowStandard.two} ${member.status === "removed" ? "text-muted-foreground" : ""}`}
      >
        <MemberWho member={member} you={you} />
        <div className={`min-w-0 flex-1 ${col.roles}`}>
          <RoleChips
            member={member}
            you={you}
            grants={grants}
            roles={roles}
            projects={projects}
            focusRow={backToRow}
          />
        </div>
        <span className={`max-md:hidden ${rowStandard.meta} ${col.joined}`}>
          <span className="sr-only">Joined </span>
          {member.joined_at ? formatMonth(member.joined_at) : "Not yet"}
        </span>
        {seesLastSeen && (
          <span className={`max-md:hidden ${rowStandard.meta} ${col.seen}`}>
            <span className="sr-only">Last seen </span>
            {lastSeenText(member)}
          </span>
        )}
        {actions.length > 0 && (
          <ActionsMenu
            label={`Actions for ${member.display_name}`}
            onRow
            menuClassName="min-w-56"
            className="max-md:absolute max-md:top-1 max-md:right-1 md:shrink-0"
            actions={actions.map(menuItem)}
          />
        )}
      </ListRow>
      {resend.error && (
        <div className="px-3 pb-2">
          <ErrorMessage error={resend.error} />
        </div>
      )}
      {mayRemove && (
        <RemoveMember
          member={member}
          open={mode === "removing"}
          finalFocus={backToRow}
          onClose={() => setMode("idle")}
          onRemoved={() => {
            setMode("idle");
            onDone(true);
          }}
        />
      )}
    </RowMenu>
  );
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The member just removed on their own page, whose row Members focuses under Removed. */
    removed?: string;
  }
}
