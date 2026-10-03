import { operations } from "@ofrecord/schemas/operations";
import { Button } from "@ofrecord/ui/components/button";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { useSuspenseQuery } from "@tanstack/react-query";
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { InlineConfirm } from "@/components/inline-confirm";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { ApiError, type Output } from "@/lib/api";
import { focusShown } from "@/lib/focus";
import { keys } from "@/lib/keys";
import { useOnline } from "@/lib/online";
import { mayGrant, mayRun, useSession } from "@/lib/session";
import {
  grantList,
  type Member,
  memberList,
  type Project,
  projectList,
  roleList,
} from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { GrantFields, type Role, TextField } from "./fields";
import { SettingsLayout } from "./settings-layout";

type Grant = Output<"list-role-grants">["items"][number];

const rowId = (memberId: string) => `member-${memberId}`;
/** Why the write buttons are disabled, which each names. */
const OFFLINE = "members-offline";
/** What shows only while a row is hovered or has focus, from 768 px. */
const onRow = "md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100";

/** The problem the server named at a field's path, joined by dots. */
const problemAt = (error: unknown, path: string) =>
  error instanceof ApiError
    ? error.issues?.find((issue) => issue.path.join(".") === path)?.message
    : undefined;

/** A grant as the role and where selects give it; "Across the organization" is the empty value. */
const grantOf = (data: FormData) => ({
  role_id: String(data.get("role_id") ?? ""),
  project_id: String(data.get("project_id") ?? "") || null,
});

/**
 * The organization's members (docs/client-architecture.md, Settings): Invite in the header, then
 * each member by name with their grants, whom an administrator may grant a role, revoke a grant
 * from, or remove. Each write shows pending on its control, then the lists as read again, and the
 * server's refusal where it was asked; focus then returns to the member's row.
 */
export function MembersPage() {
  const session = useSession();
  const online = useOnline();
  const members = useSuspenseQuery(memberList).data.items;
  const roles = [...useSuspenseQuery(roleList).data.items].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const grants = useSuspenseQuery(grantList).data.items;
  const projects = useSuspenseQuery(projectList).data.items;
  const listed = members
    .filter((m) => m.status !== "removed")
    .sort((a, b) => a.display_name.localeCompare(b.display_name));
  const grantsHere = mayGrant(session);
  const [inviting, setInviting] = useState(false);
  const inviteButton = useRef<HTMLButtonElement>(null);
  const closeInvite = () => {
    setInviting(false);
    inviteButton.current?.focus();
  };
  // The row a write settled on, focused once the lists read again show it.
  const [focusOn, setFocusOn] = useState<string | null>(null);
  useEffect(() => {
    const row = focusOn && document.getElementById(rowId(focusOn));
    if (!row) return;
    setFocusOn(null);
    focusShown(row);
  });
  const { itemProps } = useListNavigation(
    listed.map((m) => m.id),
    // Enter goes to the row's first control.
    (id) => document.getElementById(rowId(id))?.querySelector("button")?.focus(),
  );

  return (
    <SettingsLayout
      section="Members"
      actions={
        grantsHere && (
          <Button
            ref={inviteButton}
            size="sm"
            aria-expanded={inviting}
            onClick={() => setInviting(true)}
            className="max-md:h-11"
          >
            Invite
          </Button>
        )
      }
    >
      {!online && (
        <p id={OFFLINE} className="text-sm text-muted-foreground">
          You are offline. Changes to members need a connection.
        </p>
      )}
      {inviting && (
        <GrantForm
          roles={roles}
          projects={projects}
          onDone={(id) => {
            setInviting(false);
            setFocusOn(id);
          }}
          onCancel={closeInvite}
        />
      )}
      <ul aria-label="Members" className="flex flex-col divide-y border-y">
        {listed.map((member, i) => (
          <MemberRow
            key={member.id}
            member={member}
            you={member.actor_id === session.actor.id}
            mayGrant={grantsHere}
            mayRemove={mayRun(session, "remove-member")}
            grants={grants.filter((g) => g.member_id === member.id)}
            roles={roles}
            projects={projects}
            onDone={(gone) =>
              setFocusOn(gone ? ((listed[i + 1] ?? listed[i - 1])?.id ?? null) : member.id)
            }
            item={itemProps(member.id)}
          />
        ))}
      </ul>
    </SettingsLayout>
  );
}

/** The members page's outline while its lists are read. */
export function MembersSkeleton() {
  return (
    <SettingsLayout section="Members">
      <div aria-busy="true" className="flex flex-col gap-3">
        <span className="sr-only">Loading the members</span>
        {[0, 1, 2].map((n) => (
          <Skeleton key={n} className="h-12 w-full" />
        ))}
      </div>
    </SettingsLayout>
  );
}

/** The members page when its lists could not be read: why, with the request's reference. */
export function MembersError({ error }: { error: unknown }) {
  return (
    <SettingsLayout section="Members">
      <h2 className="text-sm font-medium">The members could not be loaded</h2>
      <ErrorMessage error={error} />
    </SettingsLayout>
  );
}

function MemberRow({
  member,
  you,
  mayGrant,
  mayRemove,
  grants,
  roles,
  projects,
  onDone,
  item,
}: {
  member: Member;
  you: boolean;
  mayGrant: boolean;
  mayRemove: boolean;
  grants: Grant[];
  roles: Role[];
  projects: Project[];
  /** Moves focus to the row, or to its neighbour when the member is `gone`. */
  onDone: (gone?: boolean) => void;
  item: ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
}) {
  const online = useOnline();
  const [mode, setMode] = useState<"idle" | "granting" | "removing">("idle");
  const remove = useWrite("remove-member", { invalidates: keys.administration() });
  // One grant's revocation at a time, in one press: Grant a role undoes it.
  const revoke = useWrite("revoke-role", { invalidates: keys.administration() });
  const settle = () => {
    setMode("idle");
    onDone();
  };
  return (
    <li
      id={rowId(member.id)}
      {...item}
      // The row's own keys, not those of a control inside it.
      onKeyDown={(event: KeyboardEvent) =>
        event.target === event.currentTarget && item.onKeyDown(event)
      }
      className="group flex flex-wrap gap-2 px-4 py-3 text-sm outline-none hover:bg-muted/50 focus:bg-muted focus:ring-3 focus:ring-ring/50 focus:ring-inset"
    >
      <div className="flex min-w-0 basis-full flex-wrap items-center gap-x-3 gap-y-1 md:basis-0 md:flex-1">
        <span className="font-medium">
          {member.display_name}
          {you && <span className="font-normal text-muted-foreground"> (you)</span>}
        </span>
        <span className="min-w-0 truncate text-muted-foreground">{member.email}</span>
        {member.status === "invited" && <span className="text-muted-foreground">Invited</span>}
      </div>
      {grants.length > 0 && (
        <ul className="flex basis-full flex-col gap-1 md:order-last">
          {grants.map((grant) => {
            const role = roles.find((r) => r.id === grant.role_id)?.name;
            const project = projects.find((p) => p.id === grant.project_id)?.name;
            // A grant in a project the reader cannot see is not theirs to read or revoke.
            if (!role || (grant.project_id !== null && !project)) return null;
            const line = project ? `${role} in ${project}` : `${role} across the organization`;
            const asked = revoke.variables?.input.role_grant_id === grant.id;
            return (
              <li key={grant.id} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>{line}</span>
                  {mayGrant && (
                    <CommandButton
                      variant="ghost"
                      size="xs"
                      aria-label={`Revoke ${line}`}
                      aria-describedby={online ? undefined : OFFLINE}
                      pending={revoke.isPending && asked}
                      onClick={() =>
                        revoke.mutateAsync({ role_grant_id: grant.id }).then(
                          () => onDone(),
                          () => {},
                        )
                      }
                      className={`text-muted-foreground max-md:h-11 ${onRow}`}
                    >
                      Revoke
                    </CommandButton>
                  )}
                </div>
                {asked && revoke.error && <ErrorMessage error={revoke.error} />}
              </li>
            );
          })}
        </ul>
      )}
      {mode === "idle" && (mayGrant || mayRemove) && (
        <span className={`flex gap-1 ${onRow}`}>
          {mayGrant && (
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Grant a role to ${member.display_name}`}
              onClick={() => setMode("granting")}
              className="max-md:h-11"
            >
              Grant a role
            </Button>
          )}
          {mayRemove && (
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Remove ${member.display_name}`}
              onClick={() => setMode("removing")}
              className="max-md:h-11"
            >
              Remove
            </Button>
          )}
        </span>
      )}
      {mode === "granting" && (
        <GrantForm
          member={member}
          roles={roles}
          projects={projects}
          onDone={settle}
          onCancel={settle}
        />
      )}
      {mode === "removing" && (
        <div className="basis-full md:order-last">
          <InlineConfirm
            text={operations["remove-member"].confirmation}
            action="Remove member"
            pending={remove.isPending}
            error={remove.error}
            describedBy={online ? undefined : OFFLINE}
            onConfirm={() =>
              remove.mutateAsync({ member_id: member.id }).then(
                () => onDone(true),
                () => {},
              )
            }
            onCancel={() => {
              remove.reset();
              settle();
            }}
          />
        </div>
      )}
    </li>
  );
}

/**
 * Invites a person by email with one grant, or grants `member` a role, in one project or across
 * the organization. The server says which grants the reader may give; the problems it names show
 * at their fields, with focus on the first.
 */
function GrantForm({
  member,
  roles,
  projects,
  onDone,
  onCancel,
}: {
  member?: Member;
  roles: Role[];
  projects: Project[];
  onDone: (memberId: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const online = useOnline();
  const invite = useWrite("invite-member", { invalidates: keys.administration() });
  const grant = useWrite("grant-role", { invalidates: keys.administration() });
  const { error, isPending } = member ? grant : invite;
  const under = member ? "" : "grants.0.";
  const problems = {
    email: problemAt(error, "email"),
    name: problemAt(error, "display_name"),
    role: problemAt(error, `${under}role_id`),
    where: problemAt(error, `${under}project_id`),
  };
  // Once per answer: focus goes to the first field the server found a problem with.
  useEffect(() => {
    const first = Object.entries(problems).find(([, problem]) => problem)?.[0];
    if (first) focusShown(document.getElementById(`${id}-${first}`));
  }, [error]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (member) {
      grant.mutate(
        { member_id: member.id, ...grantOf(data) },
        { onSuccess: () => onDone(member.id) },
      );
      return;
    }
    invite.mutate(
      {
        email: String(data.get("email") ?? ""),
        display_name: String(data.get("display_name") ?? ""),
        grants: [grantOf(data)],
      },
      { onSuccess: (invited) => onDone(invited.id) },
    );
  };
  const size = member ? "sm" : "default";
  return (
    // The server alone checks what was typed.
    <form
      noValidate
      onSubmit={submit}
      onKeyDown={(event) => event.key === "Escape" && onCancel()}
      aria-label={member ? `Grant a role to ${member.display_name}` : "Invite a member"}
      className="flex basis-full flex-col gap-3 md:order-last"
    >
      {!member && (
        <div className="flex flex-col gap-3 md:flex-row">
          <TextField
            id={`${id}-email`}
            name="email"
            label="Email"
            type="email"
            problem={problems.email}
            autoFocus
          />
          <TextField id={`${id}-name`} name="display_name" label="Name" problem={problems.name} />
        </div>
      )}
      <div className="flex flex-col gap-3 md:flex-row md:items-start">
        <GrantFields
          id={id}
          roles={roles}
          projects={projects}
          role={problems.role}
          where={problems.where}
          autoFocus={member !== undefined}
        />
        <div className="flex gap-2 md:mt-5.5">
          <CommandButton
            type="submit"
            size={size}
            pending={isPending}
            aria-describedby={online ? undefined : OFFLINE}
            className="max-md:h-11"
          >
            {member ? "Grant" : "Invite"}
          </CommandButton>
          <Button variant="ghost" size={size} onClick={onCancel} className="max-md:h-11">
            Cancel
          </Button>
        </div>
      </div>
      {error && !Object.values(problems).some(Boolean) && <ErrorMessage error={error} />}
    </form>
  );
}
