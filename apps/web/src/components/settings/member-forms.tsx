import { operations } from "@ofrecord/schemas/operations";
import { organizationOnly, roleSummary } from "@ofrecord/schemas/permission-text";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useForm, useStore } from "@tanstack/react-form";
import { useId } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { problemAt, Select, selectOptions, TextField, useProblems } from "@/components/fields";
import { DialogForm } from "@/components/form-dialog";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import type { FinalFocus } from "@/lib/layer-focus";
import type { Member, Project } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useWrite } from "@/lib/writes";

type Role = Output<"list-roles">["items"][number];

/**
 * Grants `member` a role in `project`, as a project's People grants one (wave 7, SA-10), the form
 * of its `FormDialog`: the roles granted across the organization only are left out, since a
 * project grant cannot be of one; a member's other grants change from their role chips on
 * Members. Granted, a toast says so (admin walkthrough 4.3).
 */
export function GrantForm({
  member,
  project,
  roles: offered,
  onDone,
}: {
  member: Member;
  project: Project;
  roles: Role[];
  onDone: (memberId: string) => void;
}) {
  const roles = offered.filter((r) => !organizationOnly(r.permissions));
  const id = useId();
  const grant = useWrite("grant-role", { invalidates: keys.administration() });
  const form = useForm({
    defaultValues: { role_id: "", reason: "" },
    onSubmit: ({ value }) => send(value),
  });
  const roleId = useStore(form.store, (state) => state.values.role_id);
  const chosen = roles.find((r) => r.id === roleId);
  const { problems, unshown } = useProblems(grant.error, [["role_id", `${id}-role`]]);

  function send(value: typeof form.state.values) {
    const reason = value.reason.trim();
    return grant
      .mutateAsync({
        member_id: member.id,
        role_id: value.role_id,
        project_id: project.id,
        ...(reason ? { reason } : {}),
      })
      .then(() => {
        say(`Granted ${chosen?.name ?? "the role"} in ${project.name} to ${member.display_name}`);
        onDone(member.id);
      })
      .catch(() => {});
  }
  return (
    // The server alone checks what was typed.
    <DialogForm
      form={form}
      label={`Grant a role to ${member.display_name}`}
      act="Grant"
      pending={grant.isPending}
      error={unshown}
    >
      <form.Field name="role_id">
        {(field) => (
          <Select
            id={`${id}-role`}
            label="Role"
            problem={problems.role_id}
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
    </DialogForm>
  );
}

/**
 * Revoking the reader's own administration (wave 7, SA-1), the one revoke asked first, in a
 * `ConfirmDialog` over the page: once it is gone they cannot grant it back, so its toast has no
 * Undo and the act is red. Another's role is removed from its chip at once, with Undo (admin
 * walkthrough 3.4). An optional reason is kept in the audit log.
 */
export function RevokeDialog({
  line,
  open,
  pending,
  error,
  onSubmit,
  onCancel,
  finalFocus,
}: {
  line: string;
  open: boolean;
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
      text={`${operations["revoke-role"].confirmation} You cannot grant it back yourself once it is gone.`}
      action="Revoke"
      reason="Reason (optional)"
      pending={pending}
      error={error}
      onConfirm={onSubmit}
      onCancel={onCancel}
      finalFocus={finalFocus}
    />
  );
}
