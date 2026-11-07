import { organizationOnly, roleSummary } from "@ofrecord/schemas/permission-text";
import { Field, FieldDescription, FieldLabel } from "@ofrecord/ui/components/field";
import { cn } from "@ofrecord/ui/lib/utils";
import { useForm, useStore } from "@tanstack/react-form";
import { XIcon } from "lucide-react";
import { type ClipboardEvent, type KeyboardEvent, useId, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FieldProblem } from "@/components/field-problem";
import { TextField, useProblems } from "@/components/fields";
import { DialogForm } from "@/components/form-dialog";
import type { Output } from "@/lib/api";
import { counted } from "@/lib/format";
import { keys } from "@/lib/keys";
import { emailsOf } from "@/lib/members";
import { isSendKey } from "@/lib/send-keys";
import { type Session, useSession } from "@/lib/session";
import type { Project } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useWrite } from "@/lib/writes";
import { administersPlace, grantLine } from "./role-chips";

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
function invitedText(items: Invited, role: string, project: string | undefined): string {
  const n = items.length;
  const again = items.filter((i) => i.outcome !== "invited").length;
  const who =
    n === 1 ? (items[0]?.member.display_name ?? "1 person") : counted(n, "person", "people");
  const more = again === 0 ? "" : again === n ? " again" : ` (${again} invited again)`;
  return `Invited ${who} as ${grantLine(role, project)}${more}`;
}

/**
 * What the reader may grant, as the server checks it (review S7): who manages members anywhere and
 * any role; a project's administrator in their projects, roles with no organization power. And
 * the meanings several offered roles share, which tell them apart from nothing, so are said only
 * where they differ (review S8).
 */
function grantable(session: Session, roles: Role[], projects: Project[]) {
  const managesAll = session.permissions.organization.includes("org.members.manage");
  const open = projects.filter((p) => !p.archived_at && administersPlace(session, p.id));
  const offered = managesAll ? roles : roles.filter((r) => !organizationOnly(r.permissions));
  const places: [string, string][] = [
    ...open.map((p): [string, string] => [p.id, p.name]),
    ...(managesAll ? [[ACROSS, "Across the organization"] as [string, string]] : []),
  ];
  const meanings = offered.map((r) => roleSummary(r.permissions));
  const shared = new Set(meanings.filter((m, _, all) => all.indexOf(m) !== all.lastIndexOf(m)));
  return { open, offered, places, managesAll, shared };
}

/** The name of the place a grant is in, none across the organization. */
const placeName = (acrossOnly: boolean, open: Project[], place: string | undefined) =>
  acrossOnly ? undefined : open.find((p) => p.id === place)?.name;

/** Every address Send would send: the chips and what is still typed. */
const addressesOf = (value: { emails: string[]; typing: string }) => [
  ...value.emails,
  ...emailsOf(value.typing).filter((e) => !value.emails.includes(e)),
];

/**
 * What a key in To does: a comma, a semicolon, a space, or Enter with an address typed makes its
 * chip (Cmd or Ctrl with Enter also sends the form); Backspace in the empty field takes the last
 * chip off; anything else types.
 */
function chipKey(
  event: KeyboardEvent<HTMLInputElement>,
  chips: number,
): "commit" | "pop" | undefined {
  const text = event.currentTarget.value.trim();
  if (text && ([",", ";", " "].includes(event.key) || event.key === "Enter")) {
    if (!isSendKey(event)) event.preventDefault();
    return "commit";
  }
  if (event.key === "Backspace" && !text && chips > 0) {
    event.preventDefault();
    return "pop";
  }
  return undefined;
}

/**
 * The refusals of a send, each kept with its address, so taking another chip off never moves it
 * (review N2); each chip's remove button by the address's place in the send, which a refusal is
 * named at; and the chips refused now, in order.
 */
function refusalsOf(
  id: string,
  sent: string[],
  chips: string[],
  problems: Record<string, string | undefined>,
) {
  const refusals = new Map(
    sent.flatMap((email, at) => {
      const problem = problems[`emails.${at}`];
      return problem ? [[email, problem] as const] : [];
    }),
  );
  const chipProblem = (email: string) => refusals.get(email);
  const chipControl = (email: string, at: number) =>
    sent.includes(email) ? `${id}-email-${sent.indexOf(email)}` : `${id}-chip-${at}`;
  const refused = chips.flatMap((email) => {
    const problem = chipProblem(email);
    return problem ? [{ email, problem }] : [];
  });
  return { chipProblem, chipControl, refused };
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
  const session = useSession();
  const invite = useWrite("invite-members", { invalidates: keys.administration() });
  const { open, offered, places, shared } = grantable(session, roles, projects);
  const asks = places.length > 1;
  // More than 15 invitations at once asks first: each is an email sent (FB-4; review S9).
  const [bulk, setBulk] = useState<{ value: Values; count: number }>();
  const form = useForm({
    defaultValues: {
      emails: again ? [again.email] : ([] as string[]),
      typing: "",
      name: again?.name ?? "",
      role_id: "",
      // A choice of place is the reader's: none is made for them where there is more than one.
      place: asks ? "" : (places[0]?.[0] ?? ACROSS),
    },
    onSubmit: ({ value }) => ask(value),
  });
  type Values = typeof form.state.values;
  // The addresses as they were sent, so a problem stays on its chip until that chip changes.
  const [sent, setSent] = useState<string[]>([]);
  const chips = useStore(form.store, (s) => s.values.emails);
  const typing = useStore(form.store, (s) => s.values.typing);
  const roleId = useStore(form.store, (s) => s.values.role_id);
  const chosen = roles.find((r) => r.id === roleId);
  const acrossOnly = chosen !== undefined && organizationOnly(chosen.permissions);
  const single = addressesOf({ emails: chips, typing }).length <= 1;
  const { problems, unshown } = useProblems(invite.error, [
    ...sent.map((_, i): [string, string] => [`emails.${i}`, `${id}-email-${i}`]),
    ["emails", `${id}-email`],
    ["display_name", `${id}-name`],
    ["grants.0.role_id", `${id}-role`],
    ["grants.0.project_id", `${id}-where`],
  ]);
  const { chipProblem, chipControl, refused } = refusalsOf(id, sent, chips, problems);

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
    const act = chipKey(event, chips.length);
    if (act === "commit") commit(event.currentTarget.value);
    if (act === "pop") form.setFieldValue("emails", chips.slice(0, -1));
  };
  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData("text");
    if (emailsOf(text).length < 2) return;
    event.preventDefault();
    commit(`${event.currentTarget.value} ${text}`);
  };

  function ask(value: Values) {
    const count = addressesOf(value).length;
    if (count > 15) {
      setBulk({ value, count });
      return;
    }
    return send(value);
  }
  function send(value: Values) {
    const emails = addressesOf(value);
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
  return (
    <DialogForm
      form={form}
      label="Invite people"
      act={single ? "Send invite" : "Send invites"}
      pending={invite.isPending}
      error={unshown}
    >
      <Field data-invalid={fieldProblem ? true : undefined}>
        <FieldLabel htmlFor={`${id}-email`}>Email addresses</FieldLabel>
        <div
          className={cn(
            "flex min-h-9 flex-wrap items-center gap-1 rounded-lg border border-input px-1.5 py-1 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring",
            (fieldProblem || refused.length > 0) && "border-destructive",
          )}
        >
          <ul aria-label="Addresses" className="contents">
            {chips.map((email, at) => {
              const problem = chipProblem(email);
              const control = chipControl(email, at);
              return (
                <li
                  key={email}
                  className={cn(
                    "inline-flex h-6 max-w-full items-center gap-1 rounded-md bg-muted pl-2 text-xs text-foreground",
                    problem && "bg-destructive/10 text-destructive",
                  )}
                >
                  <span className="truncate">{email}</span>
                  <button
                    id={control}
                    type="button"
                    aria-label={`Remove ${email}`}
                    aria-describedby={problem ? `${control}-why` : undefined}
                    onClick={() => removeChip(at)}
                    className="inline-flex size-6 items-center justify-center rounded-md outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring"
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
              <li key={email} id={`${chipControl(email, chips.indexOf(email))}-why`}>
                {email}: {problem}
              </li>
            ))}
          </ul>
        )}
        <FieldProblem id={`${id}-email`} problem={fieldProblem} />
      </Field>
      {/* Kept in its place for several addresses, disabled, so nothing below it moves (review S5). */}
      <form.Field name="name">
        {(field) => (
          <TextField
            id={`${id}-name`}
            label="Name (optional)"
            value={field.state.value}
            onChange={(event) => field.handleChange(event.target.value)}
            disabled={!single}
            description={
              single ? "Left empty, their address names them." : "Each is named from their address."
            }
            problem={problems.display_name}
          />
        )}
      </form.Field>
      <form.Field name="role_id">
        {(field) => (
          <fieldset
            className="flex min-w-0 flex-col gap-1"
            aria-describedby={problems["grants.0.role_id"] ? `${id}-role-error` : undefined}
          >
            <legend className="mb-1 text-sm font-medium">
              Role{!asks && open[0] ? ` in ${open[0].name}` : ""}
            </legend>
            {/* On a phone the sheet scrolls alone, so no list scrolls inside it (review S8). */}
            <div className="-mx-1 flex flex-col md:max-h-64 md:overflow-y-auto">
              {offered.map((role, at) => (
                <label
                  key={role.id}
                  htmlFor={at === 0 ? `${id}-role` : `${id}-role-${role.id}`}
                  className="flex cursor-pointer gap-2 rounded-md px-1 py-1.5 hover:bg-muted has-checked:bg-muted pointer-coarse:min-h-11"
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
                    {!shared.has(roleSummary(role.permissions)) && (
                      <span className="text-xs text-muted-foreground">
                        {roleSummary(role.permissions)}
                      </span>
                    )}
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
              <div className="-mx-1 flex flex-col md:max-h-40 md:overflow-y-auto">
                {places.map(([value, name], at) => (
                  <label
                    key={value}
                    htmlFor={at === 0 ? `${id}-where` : `${id}-where-${value}`}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 text-sm hover:bg-muted has-checked:bg-muted pointer-coarse:min-h-11"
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
      <ConfirmDialog
        open={bulk !== undefined}
        title={`Invite ${bulk?.count ?? 0} people${chosen ? ` as ${grantLine(chosen.name, placeName(acrossOnly, open, bulk?.value.place))}` : ""}?`}
        text="Each is emailed an invitation."
        action={`Invite ${bulk?.count ?? 0} people`}
        destructive={false}
        pending={invite.isPending}
        onConfirm={() => {
          const value = bulk?.value;
          setBulk(undefined);
          if (value) void send(value);
        }}
        onCancel={() => setBulk(undefined)}
      />
    </DialogForm>
  );
}
