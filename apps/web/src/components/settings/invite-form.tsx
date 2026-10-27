import { organizationOnly, roleSummary } from "@ofrecord/schemas/permission-text";
import { Field, FieldDescription, FieldLabel } from "@ofrecord/ui/components/field";
import { cn } from "@ofrecord/ui/lib/utils";
import { useForm, useStore } from "@tanstack/react-form";
import { XIcon } from "lucide-react";
import { type ClipboardEvent, type KeyboardEvent, useId, useState } from "react";
import { FieldProblem } from "@/components/field-problem";
import { TextField, useProblems } from "@/components/fields";
import { DialogForm } from "@/components/form-dialog";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { emailsOf } from "@/lib/members";
import type { Project } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useWrite } from "@/lib/writes";
import { grantLine } from "./role-chips";

type Role = Output<"list-roles">["items"][number];
type Invited = Output<"invite-members">["items"];

/** A removed member invited again: the form opens with their address and name. */
export interface InviteAgain {
  email: string;
  name: string;
}

/** The value a place select holds for across the organization; "" while none is chosen. */
const ACROSS = "organization";

/** What the toast says once the invitations are sent: who, as what, where, and who was invited again. */
export function invitedText(items: Invited, role: string, project: string | undefined): string {
  const n = items.length;
  const again = items.filter((i) => i.outcome !== "invited").length;
  const who = n === 1 ? (items[0]?.member.display_name ?? "1 person") : `${n} people`;
  const more = again === 0 ? "" : again === n ? " again" : ` (${again} invited again)`;
  return `Invited ${who} as ${grantLine(role, project)}${more}`;
}

/**
 * Invite people (admin walkthrough 2.2 to 2.5, 2.9), as Linear's and Notion's invite dialogs: To,
 * a chip per address (a comma, a space, Enter or a pasted list makes them); the role as a list
 * with each one's meaning, none chosen for the reader; the project only where there is more than
 * one open, never chosen for the reader; a name for a single address. Send invites is one
 * `invite-members`: every address is checked first and each refused one shows its own sentence on
 * its chip, and no one is invited until none is refused.
 */
export function InviteForm({
  roles,
  projects,
  again,
  onDone,
}: {
  roles: Role[];
  projects: Project[];
  again?: InviteAgain | undefined;
  onDone: (memberId: string) => void;
}) {
  const id = useId();
  const invite = useWrite("invite-members", { invalidates: keys.administration() });
  const open = projects.filter((p) => !p.archived_at);
  const asks = open.length > 1;
  const form = useForm({
    defaultValues: {
      emails: again ? [again.email] : ([] as string[]),
      typing: "",
      name: again?.name ?? "",
      role_id: "",
      // A choice of place is the reader's: none is made for them where there is more than one.
      place: asks ? "" : (open[0]?.id ?? ACROSS),
    },
    onSubmit: ({ value }) => send(value),
  });
  // The addresses as they were sent, so a problem stays on its chip until that chip changes.
  const [sent, setSent] = useState<string[]>([]);
  const chips = useStore(form.store, (s) => s.values.emails);
  const typing = useStore(form.store, (s) => s.values.typing);
  const roleId = useStore(form.store, (s) => s.values.role_id);
  const chosen = roles.find((r) => r.id === roleId);
  const acrossOnly = chosen !== undefined && organizationOnly(chosen.permissions);
  const all = [...chips, ...emailsOf(typing).filter((e) => !chips.includes(e))];
  const single = all.length <= 1;
  const { problems, unshown } = useProblems(invite.error, [
    ...sent.map((_, i): [string, string] => [`emails.${i}`, `${id}-email-${i}`]),
    ["emails", `${id}-email`],
    ["display_name", `${id}-name`],
    ["grants.0.role_id", `${id}-role`],
    ["grants.0.project_id", `${id}-where`],
  ]);
  const chipProblem = (email: string, at: number) =>
    sent[at] === email ? problems[`emails.${at}`] : undefined;

  const commit = (text: string) => {
    const added = emailsOf(text).filter((e) => !form.getFieldValue("emails").includes(e));
    if (added.length) form.setFieldValue("emails", [...form.getFieldValue("emails"), ...added]);
    form.setFieldValue("typing", "");
  };
  const removeChip = (at: number) => {
    form.setFieldValue(
      "emails",
      form.getFieldValue("emails").filter((_, i) => i !== at),
    );
    document.getElementById(`${id}-email`)?.focus();
  };
  // Text left typed stays text until Send reads it: making chips on blur would move what the
  // pointer is on its way to, as the field grows (interaction standard ST-1).
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    const text = event.currentTarget.value;
    if ([",", ";", " "].includes(event.key) || (event.key === "Enter" && text.trim())) {
      if (!text.trim()) return;
      // Enter with an address typed makes its chip; Enter with none sends the form.
      if (!(event.key === "Enter" && (event.metaKey || event.ctrlKey))) event.preventDefault();
      commit(text);
    } else if (event.key === "Backspace" && !text && chips.length) {
      event.preventDefault();
      form.setFieldValue("emails", chips.slice(0, -1));
    }
  };
  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData("text");
    if (emailsOf(text).length < 2) return;
    event.preventDefault();
    commit(`${event.currentTarget.value} ${text}`);
  };

  function send(value: typeof form.state.values) {
    const emails = [
      ...value.emails,
      ...emailsOf(value.typing).filter((e) => !value.emails.includes(e)),
    ];
    form.setFieldValue("emails", emails);
    form.setFieldValue("typing", "");
    setSent(emails);
    const name = value.name.trim();
    const place = acrossOnly ? ACROSS : value.place;
    const project_id = place === ACROSS ? null : place;
    return invite
      .mutateAsync({
        emails,
        ...(name && emails.length === 1 ? { display_name: name } : {}),
        grants: [{ role_id: value.role_id, project_id }],
      })
      .then(({ items }) => {
        const where = open.find((p) => p.id === project_id)?.name;
        say(invitedText(items, chosen?.name ?? "a role", where));
        const first = items[0]?.member.id;
        if (first) onDone(first);
      })
      .catch(() => {});
  }

  const fieldProblem = problems.emails;
  const refused = sent.flatMap((email, at) => {
    const problem = chips[at] === email ? chipProblem(email, at) : undefined;
    return problem ? [{ email, problem }] : [];
  });
  return (
    <DialogForm
      form={form}
      label="Invite people"
      act={single ? "Send invite" : "Send invites"}
      pending={invite.isPending}
      error={unshown}
    >
      <Field data-invalid={fieldProblem || refused.length ? true : undefined}>
        <FieldLabel htmlFor={`${id}-email`}>Email addresses</FieldLabel>
        <div
          className={cn(
            "flex min-h-9 flex-wrap items-center gap-1 rounded-lg border border-input px-1.5 py-1 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
            (fieldProblem || refused.length > 0) && "border-destructive",
          )}
        >
          <ul aria-label="Addresses" className="contents">
            {chips.map((email, at) => {
              const problem = chipProblem(email, at);
              return (
                <li
                  key={email}
                  className={cn(
                    "inline-flex h-6 max-w-full items-center gap-1 rounded-md bg-muted pl-2 text-xs",
                    problem && "bg-destructive/10 text-destructive",
                  )}
                >
                  <span className="truncate">{email}</span>
                  <button
                    id={`${id}-email-${at}`}
                    type="button"
                    aria-label={`Remove ${email}`}
                    aria-describedby={problem ? `${id}-email-${at}-why` : undefined}
                    onClick={() => removeChip(at)}
                    className="inline-flex size-6 items-center justify-center rounded-md outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    <XIcon aria-hidden className="size-3" />
                  </button>
                </li>
              );
            })}
          </ul>
          <form.Field name="typing">
            {(field) => (
              <input
                id={`${id}-email`}
                type="text"
                inputMode="email"
                autoComplete="off"
                spellCheck={false}
                placeholder={chips.length ? "" : "name@agency.gov, another@agency.gov"}
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
                onKeyDown={onKey}
                onPaste={onPaste}
                aria-invalid={fieldProblem ? true : undefined}
                aria-describedby={fieldProblem ? `${id}-email-error` : undefined}
                aria-required
                className="h-7 min-w-40 flex-1 bg-transparent px-1 text-sm outline-none"
              />
            )}
          </form.Field>
        </div>
        {refused.length > 0 && (
          <ul
            aria-label="Addresses refused"
            className="flex flex-col gap-0.5 text-sm text-destructive"
          >
            {refused.map(({ email, problem }) => (
              <li key={email} id={`${id}-email-${sent.indexOf(email)}-why`}>
                {email}: {problem}
              </li>
            ))}
          </ul>
        )}
        <FieldProblem id={`${id}-email`} problem={fieldProblem} />
      </Field>
      {single && (
        <form.Field name="name">
          {(field) => (
            <TextField
              id={`${id}-name`}
              label="Name (optional)"
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              description="Left empty, their address names them."
              problem={problems.display_name}
            />
          )}
        </form.Field>
      )}
      <form.Field name="role_id">
        {(field) => (
          <fieldset
            className="flex min-w-0 flex-col gap-1"
            aria-describedby={problems["grants.0.role_id"] ? `${id}-role-error` : undefined}
          >
            <legend className="mb-1 text-sm font-medium">
              Role{!asks && open[0] ? ` in ${open[0].name}` : ""}
            </legend>
            <div className="-mx-1 flex max-h-64 flex-col overflow-y-auto">
              {roles.map((role, at) => (
                <label
                  key={role.id}
                  htmlFor={at === 0 ? `${id}-role` : `${id}-role-${role.id}`}
                  className="flex cursor-pointer gap-2 rounded-md px-1 py-1.5 hover:bg-muted has-checked:bg-muted max-md:min-h-11"
                >
                  <input
                    id={at === 0 ? `${id}-role` : `${id}-role-${role.id}`}
                    type="radio"
                    name={`${id}-role`}
                    value={role.id}
                    checked={field.state.value === role.id}
                    onChange={() => field.handleChange(role.id)}
                    aria-invalid={problems["grants.0.role_id"] ? true : undefined}
                    className="mt-0.5 size-4 shrink-0 accent-primary"
                  />
                  <span className="flex min-w-0 flex-col">
                    <span className="text-sm">{role.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {roleSummary(role.permissions)}
                      {organizationOnly(role.permissions) ? " Across the organization." : ""}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <FieldProblem id={`${id}-role`} problem={problems["grants.0.role_id"]} />
          </fieldset>
        )}
      </form.Field>
      {asks && !acrossOnly && (
        <form.Field name="place">
          {(field) => (
            <fieldset
              className="flex min-w-0 flex-col gap-1"
              aria-describedby={problems["grants.0.project_id"] ? `${id}-where-error` : undefined}
            >
              <legend className="mb-1 text-sm font-medium">Where</legend>
              <div className="-mx-1 flex max-h-40 flex-col overflow-y-auto">
                {[
                  ...open.map((p): [string, string] => [p.id, p.name]),
                  [ACROSS, "Across the organization"] as [string, string],
                ].map(([value, name], at) => (
                  <label
                    key={value}
                    htmlFor={at === 0 ? `${id}-where` : `${id}-where-${value}`}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 text-sm hover:bg-muted has-checked:bg-muted max-md:min-h-11"
                  >
                    <input
                      id={at === 0 ? `${id}-where` : `${id}-where-${value}`}
                      type="radio"
                      name={`${id}-where`}
                      value={value}
                      checked={field.state.value === value}
                      onChange={() => field.handleChange(value)}
                      aria-invalid={problems["grants.0.project_id"] ? true : undefined}
                      className="size-4 shrink-0 accent-primary"
                    />
                    {name}
                  </label>
                ))}
              </div>
              <FieldProblem id={`${id}-where`} problem={problems["grants.0.project_id"]} />
            </fieldset>
          )}
        </form.Field>
      )}
      {asks && acrossOnly && chosen && (
        <FieldDescription>{chosen.name} is granted across the organization.</FieldDescription>
      )}
    </DialogForm>
  );
}
