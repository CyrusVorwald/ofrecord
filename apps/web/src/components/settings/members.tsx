import { emailStateText } from "@ofrecord/schemas/email-addresses";
import { operations } from "@ofrecord/schemas/operations";
import { Button } from "@ofrecord/ui/components/button";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { Select, selectOptions, TextField, useProblems } from "@/components/fields";
import { InlineConfirm } from "@/components/inline-confirm";
import { ListGroup, ListRow } from "@/components/list-rows";
import { useListNavigation } from "@/hooks/use-list-navigation";
import type { Output } from "@/lib/api";
import { useFocusOn } from "@/lib/focus";
import { keys } from "@/lib/keys";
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
import { SettingsLayout, useOfflineReason } from "./settings-layout";

type Grant = Output<"list-role-grants">["items"][number];
type Role = Output<"list-roles">["items"][number];

const rowId = (memberId: string) => `member-${memberId}`;
/** What shows only while a row is hovered or has focus, from 768 px. */
const onRow = "md:opacity-0 md:group-hover/item:opacity-100 md:group-focus-within/item:opacity-100";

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
  const navigate = useNavigate();
  const asked = useSearch({
    strict: false,
    select: (search: { invite?: true | undefined }) => !!search.invite,
  });
  const [inviting, setInviting] = useState(asked && grantsHere);
  // Asked for while shown, it opens; the address then forgets it, so a reload does not reopen it.
  if (asked && !inviting && grantsHere) setInviting(true);
  useEffect(() => {
    if (asked) void navigate({ to: ".", search: {}, replace: true });
  }, [asked, navigate]);
  const inviteButton = useRef<HTMLButtonElement>(null);
  const closeInvite = () => {
    setInviting(false);
    inviteButton.current?.focus();
  };
  const focusOn = useFocusOn();
  const { itemProps } = useListNavigation(
    listed.map((m) => m.id),
    // Enter goes to the row's first control.
    (id) => document.getElementById(rowId(id))?.querySelector("button")?.focus(),
    false,
    { primary: true },
  );

  return (
    <SettingsLayout
      section="Members"
      actions={
        grantsHere && (
          <Button
            ref={inviteButton}
            variant="outline"
            touch
            aria-expanded={inviting}
            onClick={() => setInviting(true)}
          >
            <PlusIcon aria-hidden />
            Invite
          </Button>
        )
      }
    >
      {inviting && (
        <GrantForm
          roles={roles}
          projects={projects}
          onDone={(id) => {
            setInviting(false);
            focusOn(rowId(id));
          }}
          onCancel={closeInvite}
        />
      )}
      <ListGroup name="Members" layout="plain">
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
            onDone={(gone) => {
              const next = gone ? (listed[i + 1] ?? listed[i - 1]) : member;
              if (next) focusOn(rowId(next.id));
            }}
            item={itemProps(member.id)}
          />
        ))}
      </ListGroup>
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
  const offline = useOfflineReason();
  const [mode, setMode] = useState<"idle" | "granting" | "removing">("idle");
  const remove = useWrite("remove-member", { invalidates: keys.administration() });
  const revoke = useWrite("revoke-role", { invalidates: keys.administration() });
  const settle = () => {
    setMode("idle");
    onDone();
  };
  return (
    <ListRow layout="plain" render={<li />} id={rowId(member.id)} {...item} className="gap-1">
      <div className="flex min-w-0 basis-full flex-wrap items-center gap-x-3 gap-y-1 md:basis-0 md:flex-1">
        <span className="font-medium">
          {member.display_name}
          {you && <span className="font-normal text-muted-foreground"> (you)</span>}
        </span>
        <span className="min-w-0 truncate text-muted-foreground">{member.email}</span>
        {member.email_state && (
          <span className="text-destructive">{emailStateText[member.email_state]}</span>
        )}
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
                      aria-describedby={offline}
                      pending={revoke.isPending && asked}
                      disabled={revoke.isPending}
                      onClick={() =>
                        revoke.mutateAsync({ role_grant_id: grant.id }).then(
                          () => onDone(),
                          () => {},
                        )
                      }
                      touch
                      className={`text-muted-foreground ${onRow}`}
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
              touch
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
              touch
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
            describedBy={offline}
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
    </ListRow>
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
  const offline = useOfflineReason();
  const invite = useWrite("invite-member", { invalidates: keys.administration() });
  const grant = useWrite("grant-role", { invalidates: keys.administration() });
  const { error, isPending } = member ? grant : invite;
  const under = member ? "" : "grants.0.";
  const { problems, unshown } = useProblems(error, [
    ["email", `${id}-email`],
    ["display_name", `${id}-name`],
    [`${under}role_id`, `${id}-role`],
    [`${under}project_id`, `${id}-where`],
  ]);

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
  return (
    // The server alone checks what was typed.
    <form
      noValidate
      onSubmit={submit}
      onKeyDown={(event) => event.key === "Escape" && onCancel()}
      aria-label={member ? `Grant a role to ${member.display_name}` : "Invite a member"}
      className={`flex basis-full flex-col gap-3 ${member ? "md:order-last" : ""}`}
    >
      {!member && (
        <div className="flex flex-col gap-3 md:flex-row">
          <TextField
            id={`${id}-email`}
            name="email"
            label="Email"
            type="email"
            problem={problems.email}
            aria-required
            autoFocus
          />
          <TextField
            id={`${id}-name`}
            name="display_name"
            label="Name"
            problem={problems.display_name}
            aria-required
          />
        </div>
      )}
      <div className="flex flex-col gap-3 md:flex-row md:items-end">
        <GrantFields
          id={id}
          roles={roles}
          projects={projects}
          roleProblem={problems[`${under}role_id`]}
          whereProblem={problems[`${under}project_id`]}
          autoFocus={member !== undefined}
        />
        <div className="flex gap-2">
          <CommandButton type="submit" touch pending={isPending} aria-describedby={offline}>
            {member ? "Grant" : "Invite"}
          </CommandButton>
          <Button variant="ghost" touch onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
      {unshown && <ErrorMessage error={unshown} />}
    </form>
  );
}

/** The role, from every role of the organization, and where: an open project or the organization. */
function GrantFields({
  id,
  roles,
  projects,
  roleProblem,
  whereProblem,
  autoFocus,
}: {
  id: string;
  roles: Role[];
  projects: Project[];
  roleProblem: string | undefined;
  whereProblem: string | undefined;
  autoFocus?: boolean;
}) {
  const open = projects.filter((p) => !p.archived_at);
  return (
    <>
      <Select
        id={`${id}-role`}
        label="Role"
        problem={roleProblem}
        className="md:w-auto"
        name="role_id"
        defaultValue=""
        aria-required
        autoFocus={autoFocus}
      >
        <NativeSelectOption value="">Choose a role</NativeSelectOption>
        {selectOptions(roles.map((r) => [r.id, r.name]))}
      </Select>
      <Select
        id={`${id}-where`}
        label="Where"
        problem={whereProblem}
        className="md:w-auto"
        name="project_id"
        defaultValue={open[0]?.id ?? ""}
      >
        {selectOptions(open.map((p) => [p.id, p.name]))}
        <NativeSelectOption value="">Across the organization</NativeSelectOption>
      </Select>
    </>
  );
}
