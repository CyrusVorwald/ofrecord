import { Button } from "@ofrecord/ui/components/button";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { type FormEvent, useId, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { Select, selectOptions, TextField, useProblems } from "@/components/fields";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { emailsOf } from "@/lib/members";
import type { Member, Project } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useWrite } from "@/lib/writes";
import { useOfflineReason } from "./settings-layout";

type Role = Output<"list-roles">["items"][number];

/** A removed member invited again: the form opens with their address and name. */
export interface InviteAgain {
  email: string;
  name: string;
}

/** A grant as the role and where selects give it; "Across the organization" is the empty value. */
const grantOf = (data: FormData) => ({
  role_id: String(data.get("role_id") ?? ""),
  project_id: String(data.get("project_id") ?? "") || null,
});

/** An address the server refused, with its sentence. */
interface Refused {
  email: string;
  message: string;
}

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
 * organization (wave 7, SA-2): several addresses at once, comma or space separated, as Linear's
 * invite takes them, each its own `invite-member`; a name only for one address, and optional, the
 * server naming a person from their address without it. The server says which grants the reader
 * may give; the problems it names show at their fields, with focus on the first, and an address it
 * refused among several is named under Emails with its sentence.
 */
export function GrantForm({
  member,
  again,
  roles,
  projects,
  onDone,
  onCancel,
}: {
  member?: Member;
  again?: InviteAgain | undefined;
  roles: Role[];
  projects: Project[];
  onDone: (memberId: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const offline = useOfflineReason();
  const invalidates = keys.administration();
  const invite = useWrite("invite-member", { invalidates });
  const grant = useWrite("grant-role", { invalidates });
  const [emails, setEmails] = useState(again?.email ?? "");
  const [refused, setRefused] = useState<Refused[]>([]);
  const [sending, setSending] = useState(false);
  const several = emailsOf(emails).length > 1;
  const { error, isPending } = member ? grant : invite;
  const under = member ? "" : "grants.0.";
  const { problems, unshown } = useProblems(several ? null : error, [
    ["email", `${id}-email`],
    ["display_name", `${id}-name`],
    [`${under}role_id`, `${id}-role`],
    [`${under}project_id`, `${id}-where`],
  ]);

  const inviteAll = async (addresses: string[], grants: ReturnType<typeof grantOf>) => {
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
    setEmails(failed.map((f) => f.email).join(", "));
    document.getElementById(`${id}-email`)?.focus();
  };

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
    const addresses = emailsOf(emails);
    const name = String(data.get("display_name") ?? "").trim();
    setRefused([]);
    if (addresses.length > 1) {
      void inviteAll(addresses, grantOf(data));
      return;
    }
    invite.mutate(
      {
        email: addresses[0] ?? "",
        ...(name ? { display_name: name } : {}),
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
      aria-label={member ? `Grant a role to ${member.display_name}` : "Invite people"}
      className={`flex basis-full flex-col gap-3 ${member ? "" : "rounded-lg border p-4"}`}
    >
      {!member && (
        <div className="flex flex-col gap-3 md:flex-row md:items-start">
          <TextField
            id={`${id}-email`}
            name="emails"
            label="Emails"
            type="text"
            inputMode="email"
            placeholder="name@agency.gov, another@agency.gov"
            value={emails}
            onChange={(event) => setEmails(event.target.value)}
            problem={
              problems.email ??
              (refused.length > 0
                ? refused.map((r) => `${r.email}: ${r.message}`).join(" ")
                : undefined)
            }
            aria-required
            autoFocus
          />
          <TextField
            id={`${id}-name`}
            name="display_name"
            label="Name (optional)"
            defaultValue={again?.name ?? ""}
            disabled={several}
            description={several ? "Each is named from their address." : undefined}
            problem={problems.display_name}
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
          <CommandButton
            type="submit"
            touch
            pending={isPending || sending}
            aria-describedby={offline}
          >
            {member ? "Grant" : "Invite"}
          </CommandButton>
          <Button variant="ghost" touch onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
      {unshown && !several && <ErrorMessage error={unshown} />}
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
