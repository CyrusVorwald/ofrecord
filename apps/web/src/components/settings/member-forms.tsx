import { operations } from "@ofrecord/schemas/operations";
import {
  organizationOnly,
  organizationOnlyText,
  roleSummary,
} from "@ofrecord/schemas/permission-text";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useForm, useStore } from "@tanstack/react-form";
import { useId, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { problemAt, Select, selectOptions, TextField, useProblems } from "@/components/fields";
import { DialogForm, type FinalFocus } from "@/components/form-dialog";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { emailsOf } from "@/lib/members";
import type { Member, Project } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useWrite } from "@/lib/writes";

type Role = Output<"list-roles">["items"][number];

/** A removed member invited again: the form opens with their address and name. */
export interface InviteAgain {
  email: string;
  name: string;
}

/** A grant the form gives: a role, in one project or, with null, across the organization. */
type GrantValues = { role_id: string; project_id: string | null };

/** An address the server refused, with its sentence. */
interface Refused {
  email: string;
  message: string;
}

/** The roles a grant may be of: in one fixed project, only those with no organization permission. */
const rolesFor = (roles: Role[], project: Project | undefined) =>
  project ? roles.filter((r) => !organizationOnly(r.permissions)) : roles;

/**
 * Where a grant may be: each open project and across the organization, or the one project a
 * project's People grants in.
 */
const whereChoices = (open: Project[], project: Project | undefined): [string, string][] => [
  ...open.map((p): [string, string] => [p.id, p.name]),
  ...(project ? [] : [["", "Across the organization"] as [string, string]]),
];

/** Invites each address in turn: those refused with the server's sentence, and the first made. */
async function inviteEach(
  addresses: string[],
  send: (email: string) => Promise<{ id: string }>,
): Promise<{ failed: Refused[]; first: string | undefined }> {
  const failed: Refused[] = [];
  let first: string | undefined;
  for (const email of addresses) {
    try {
      // Sent before `??=` reads it: `first ??= await send(…)` would skip every send after the first.
      const made = await send(email);
      first ??= made.id;
    } catch (e) {
      failed.push({ email, message: e instanceof Error ? e.message : "It was refused." });
    }
  }
  return { failed, first };
}

/**
 * Invites people by email with one grant, or grants `member` a role, in one project or across the
 * organization (wave 7, SA-2), the form of a `FormDialog` (review S8: the shared `DialogForm`):
 * several addresses at once, comma or space separated, as Linear's invite takes them, each its own
 * `invite-member`; a name only for one address, and optional, the server naming a person from
 * their address without it. The server says which grants the reader may give; the problems it
 * names show at their fields, and an address it refused among several is named under Emails with
 * its sentence.
 */
export function GrantForm({
  member,
  project,
  again,
  roles: offered,
  projects,
  onDone,
}: {
  member?: Member;
  /**
   * The one project the grant is in, as a project's People grants it (SA-10): Where is not asked,
   * and the roles granted across the organization only are left out.
   */
  project?: Project | undefined;
  again?: InviteAgain | undefined;
  roles: Role[];
  projects: Project[];
  onDone: (memberId: string) => void;
}) {
  const roles = rolesFor(offered, project);
  const id = useId();
  const invalidates = keys.administration();
  const invite = useWrite("invite-member", { invalidates });
  const grant = useWrite("grant-role", { invalidates });
  const [refused, setRefused] = useState<Refused[]>([]);
  const [sending, setSending] = useState(false);
  const open = project ? [project] : projects.filter((p) => !p.archived_at);
  const form = useForm({
    defaultValues: {
      emails: again?.email ?? "",
      name: again?.name ?? "",
      role_id: "",
      project_id: open[0]?.id ?? "",
      reason: "",
    },
    onSubmit: ({ value }) => send(value),
  });
  const emails = useStore(form.store, (state) => state.values.emails);
  // A role with an organization permission is granted across the organization only, so Where is
  // set there and fixed, with the server's own sentence, before anything is sent (SA-4).
  const roleId = useStore(form.store, (state) => state.values.role_id);
  const chosen = roles.find((r) => r.id === roleId);
  const acrossOnly = chosen !== undefined && organizationOnly(chosen.permissions);
  const several = emailsOf(emails).length > 1;
  const { error, isPending } = member ? grant : invite;
  const under = member ? "" : "grants.0.";
  const { problems, unshown } = useProblems(several ? null : error, [
    ["email", `${id}-email`],
    ["display_name", `${id}-name`],
    [`${under}role_id`, `${id}-role`],
    [`${under}project_id`, `${id}-where`],
  ]);

  const inviteAll = async (addresses: string[], grants: GrantValues) => {
    setSending(true);
    const { failed, first } = await inviteEach(addresses, (email) =>
      invite.mutateAsync({ email, grants: [grants] }),
    );
    setSending(false);
    const sent = addresses.length - failed.length;
    if (sent > 0) say(`Invited ${sent} ${sent === 1 ? "person" : "people"}`);
    if (failed.length === 0 && first) {
      onDone(first);
      return;
    }
    setRefused(failed);
    form.setFieldValue("emails", failed.map((f) => f.email).join(", "));
    document.getElementById(`${id}-email`)?.focus();
  };

  function send(value: typeof form.state.values) {
    const grants = {
      role_id: value.role_id,
      project_id: acrossOnly ? null : value.project_id || null,
    };
    if (member) {
      const reason = value.reason.trim();
      grant.mutate(
        { member_id: member.id, ...grants, ...(reason ? { reason } : {}) },
        { onSuccess: () => onDone(member.id) },
      );
      return;
    }
    const addresses = emailsOf(value.emails);
    const name = value.name.trim();
    setRefused([]);
    if (addresses.length > 1) {
      void inviteAll(addresses, grants);
      return;
    }
    invite.mutate(
      { email: addresses[0] ?? "", ...(name ? { display_name: name } : {}), grants: [grants] },
      { onSuccess: (invited) => onDone(invited.id) },
    );
  }
  return (
    // The server alone checks what was typed.
    <DialogForm
      form={form}
      label={member ? `Grant a role to ${member.display_name}` : "Invite people"}
      act={member ? "Grant" : "Invite"}
      pending={isPending || sending}
      error={several ? null : unshown}
    >
      {!member && (
        <>
          <form.Field name="emails">
            {(field) => (
              <TextField
                id={`${id}-email`}
                label="Emails"
                type="text"
                inputMode="email"
                placeholder="name@agency.gov, another@agency.gov"
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
                problem={
                  problems.email ??
                  (refused.length > 0
                    ? refused.map((r) => `${r.email}: ${r.message}`).join(" ")
                    : undefined)
                }
                aria-required
              />
            )}
          </form.Field>
          <form.Field name="name">
            {(field) => (
              <TextField
                id={`${id}-name`}
                label="Name (optional)"
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
                disabled={several}
                description={several ? "Each is named from their address." : undefined}
                problem={problems.display_name}
              />
            )}
          </form.Field>
        </>
      )}
      <form.Field name="role_id">
        {(field) => (
          <Select
            id={`${id}-role`}
            label="Role"
            problem={problems[`${under}role_id`]}
            value={field.state.value}
            onChange={field.handleChange}
            description={chosen && roleSummary(chosen.permissions)}
            aria-required
          >
            <NativeSelectOption value="">Choose a role</NativeSelectOption>
            {selectOptions(roles.map((r) => [r.id, r.name]))}
          </Select>
        )}
      </form.Field>
      <form.Field name="project_id">
        {(field) => (
          <Select
            id={`${id}-where`}
            label="Where"
            problem={problems[`${under}project_id`]}
            value={acrossOnly ? "" : field.state.value}
            onChange={field.handleChange}
            disabled={acrossOnly}
            description={acrossOnly && chosen ? organizationOnlyText(chosen.name) : undefined}
          >
            {selectOptions(whereChoices(open, project))}
          </Select>
        )}
      </form.Field>
      {member && (
        <form.Field name="reason">
          {(field) => (
            <TextField
              id={`${id}-reason`}
              label="Reason (optional)"
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              problem={problemAt(grant.error, "reason")}
            />
          )}
        </form.Field>
      )}
    </DialogForm>
  );
}

/**
 * Revoking a grant (wave 7, SA-1), asked in a `ConfirmDialog` over the page (review S8): an
 * optional reason, kept in the audit log, and Revoke, which is undone from its toast. The reader's
 * own administration says so first with the registry's sentence, the act red, since once it is
 * gone they cannot grant it back and its toast has no Undo.
 */
export function RevokeDialog({
  line,
  open,
  own,
  pending,
  error,
  onSubmit,
  onCancel,
  finalFocus,
}: {
  line: string;
  open: boolean;
  own: boolean;
  pending: boolean;
  error: Error | null;
  onSubmit: (reason: string) => void;
  onCancel: () => void;
  finalFocus?: FinalFocus | undefined;
}) {
  return (
    <ConfirmDialog
      open={open}
      title={`Revoke ${line}?`}
      text={
        own
          ? `${operations["revoke-role"].confirmation} You cannot grant it back yourself once it is gone.`
          : "It is revoked at once, and its toast has Undo."
      }
      action="Revoke"
      destructive={own}
      reason="Reason (optional)"
      pending={pending}
      error={error}
      onConfirm={onSubmit}
      onCancel={onCancel}
      finalFocus={finalFocus}
    />
  );
}
