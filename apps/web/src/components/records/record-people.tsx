import { emailStateText } from "@ofrecord/schemas/email-addresses";
import { operations } from "@ofrecord/schemas/operations";
import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { useForm } from "@tanstack/react-form";
import { useId, useRef, useState } from "react";
import { ActionsMenu } from "@/components/actions-menu";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { TextField, useProblems } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { ListGroup, ListRow, RowContent, RowReason, RowTitle } from "@/components/list-rows";
import { RowMenu } from "@/components/row-menu";
import { Section } from "@/components/section";
import { bind, inGroup, useActions } from "@/lib/actions";
import type { Output } from "@/lib/api";
import { useFocusOn } from "@/lib/focus";
import { formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
import { mayRun, useSession } from "@/lib/session";
import { useActorNames } from "@/lib/tables";
import { useRoundKey, useWrite } from "@/lib/writes";

type Person = NonNullable<Output<"get-records-by-ids">["items"][number]["people"]>[number];

/** What the invite form says the people invited may do and never do, as the reference apps say a guest's reach. */
const INVITE_LINE =
  "They get an email each time a case asks them for something, and see only what it asks. They never sign in or pay for a seat.";

const INVITE = "invite-person";
/** I opens the invite form on a Party's record (OBJ-X3). */
const INVITE_KEY = bind("i");
const rowId = (actorId: string) => `person-${actorId}`;
/** What shows only while a row is hovered or holds focus, from 768 px. */
const onRow =
  "md:opacity-0 md:group-hover/person:opacity-100 md:group-focus-within/person:opacity-100";
/** Writes to a party's people read its record, every case, and the names again. */
const invalidates = [keys.lists("records"), keys.lists("cases"), keys.lists("actors")];

/**
 * A Party's people (docs/client/objects-and-records.md, Objects and records): each External Participant
 * invited, the name over their email, who invited them and when, and when they last acted, counted
 * in the heading; a disabled one after them, muted with who disabled them. Invite, in the heading,
 * opens a dialog over the page, which never moves (wave 7, CT-3); Disable and Enable are in each
 * row's menu and ask first in a dialog, since each reaches past the app (FB-4).
 */
export function RecordPeople({
  recordId,
  people,
  inviting: invitingAtFirst = false,
}: {
  recordId: string;
  people: Person[];
  /** Whether the form is open as the page opens, as `?invite` asks. */
  inviting?: boolean;
}) {
  const mayInvite = mayRun(useSession(), "invite-external-participant");
  const [inviting, setInviting] = useState(invitingAtFirst && mayInvite);
  const focusOn = useFocusOn();
  const open = () => setInviting(true);
  // useActions keeps whatever it is given each render, so the list needs no memo (web.md).
  useActions(
    mayInvite && !inviting
      ? inGroup("Record", [
          { id: INVITE, label: "Invite someone", key: INVITE_KEY, kind: "focus", run: open },
        ])
      : [],
  );
  // The person just invited, whose row takes focus as the dialog closes; else Invite does.
  const invited = useRef<string | null>(null);
  return (
    <Section
      id="people"
      title={`People ${people.filter((p) => !p.disabled_at).length}`}
      actions={
        mayInvite && (
          <FormDialog
            open={inviting}
            onOpenChange={(next) => {
              if (next) invited.current = null;
              setInviting(next);
            }}
            title="Invite someone"
            description={INVITE_LINE}
            size="sm"
            finalFocus={() =>
              (invited.current && document.getElementById(rowId(invited.current))) ||
              document.getElementById(INVITE)
            }
            trigger={
              <Button
                id={INVITE}
                variant="ghost"
                size="sm"
                touch
                aria-keyshortcuts={INVITE_KEY.aria}
              >
                Invite
              </Button>
            }
          >
            <InviteForm
              recordId={recordId}
              onDone={(actorId) => {
                invited.current = actorId;
                setInviting(false);
              }}
            />
          </FormDialog>
        )
      }
    >
      {people.length === 0 ? (
        <p className="text-muted-foreground">No one is invited.</p>
      ) : (
        <ListGroup name="People" layout="plain">
          {people.map((person) => (
            <PersonRow
              key={person.actor_id}
              person={person}
              recordId={recordId}
              manages={mayInvite}
              onDone={() => focusOn(rowId(person.actor_id))}
            />
          ))}
        </ListGroup>
      )}
    </Section>
  );
}

/** "Invited 3 September 2026 by Avery Admin", then when they last acted, if they have. */
function personLines(person: Person, nameOf: (id: string) => string | null) {
  const by = (id: string | null) => (id ? ` by ${nameOf(id) ?? "someone"}` : "");
  if (person.disabled_at)
    return [`Disabled ${formatDate(person.disabled_at)}${by(person.disabled_by_actor_id)}`];
  return [
    `Invited ${formatDate(person.invited_at)}${by(person.invited_by_actor_id)}`,
    ...(person.last_acted_at ? [`Last acted ${formatDate(person.last_acted_at)}`] : []),
  ];
}

function PersonRow({
  person,
  recordId,
  manages,
  onDone,
}: {
  person: Person;
  recordId: string;
  manages: boolean;
  onDone: () => void;
}) {
  const nameOf = useActorNames();
  const [confirming, setConfirming] = useState(false);
  const disable = useWrite("disable-external-participant", { invalidates });
  const enable = useWrite("invite-external-participant", { invalidates });
  const disabled = person.disabled_at !== null;
  const write = disabled ? enable : disable;
  const act = disabled ? "Enable" : "Disable";
  // Disable confirms with what it would close, which the row carries for whoever may disable.
  const confirmation = disabled
    ? operations["invite-external-participant"].confirmation
    : person.disabling?.confirmation;
  const may = manages && confirmation !== undefined;
  const settle = () => {
    write.reset();
    setConfirming(false);
    onDone();
  };
  const actions = may
    ? [
        {
          id: "person-access",
          label: act,
          scope: "row" as const,
          kind: "focus" as const,
          destructive: !disabled,
          run: () => setConfirming(true),
        },
      ]
    : [];
  return (
    <RowMenu
      label={person.display_name}
      actions={actions}
      render={
        <li
          id={rowId(person.actor_id)}
          tabIndex={-1}
          className="group/person flex flex-col rounded-lg outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
        />
      }
    >
      <ListRow className={cn("select-auto", disabled && "text-muted-foreground")}>
        <RowContent>
          <RowTitle className="font-medium">{person.display_name}</RowTitle>
          <RowReason>
            {[
              person.email,
              ...(person.email_state ? [emailStateText[person.email_state]] : []),
              ...personLines(person, nameOf),
            ].join(" · ")}
          </RowReason>
        </RowContent>
        {may && (
          <ActionsMenu
            label={`${act} ${person.display_name}`}
            className={onRow}
            actions={[
              { label: act, opens: true, destructive: !disabled, run: () => setConfirming(true) },
            ]}
          />
        )}
      </ListRow>
      {confirmation && (
        <ConfirmDialog
          open={confirming}
          title={`${act} ${person.display_name}?`}
          text={confirmation}
          action={act}
          destructive={!disabled}
          pending={write.isPending}
          error={write.error}
          finalFocus={() => document.getElementById(rowId(person.actor_id))}
          onConfirm={() =>
            (disabled
              ? enable.mutateAsync({
                  record_id: recordId,
                  email: person.email,
                  display_name: person.display_name,
                })
              : disable.mutateAsync({ actor_id: person.actor_id })
            ).then(settle, () => {})
          }
          onCancel={settle}
        />
      )}
    </RowMenu>
  );
}

/**
 * Invites a person for the party by name and email, held by TanStack Form; the server checks what
 * was typed, and an address another person holds shows at Email in the server's words.
 */
function InviteForm({ recordId, onDone }: { recordId: string; onDone: (actorId: string) => void }) {
  const id = useId();
  const invite = useWrite("invite-external-participant", { invalidates });
  const round = useRoundKey();
  const form = useForm({
    defaultValues: { display_name: "", email: "" },
    onSubmit: ({ value }) =>
      round
        .send((key) => invite.mutateAsync({ record_id: recordId, ...value }, key))
        .then((made) => {
          form.reset();
          onDone(made.actor_id);
        }),
  });
  const { problems, unshown } = useProblems(invite.error, [
    ["display_name", `${id}-display_name`],
    ["email", `${id}-email`],
  ]);
  return (
    <DialogForm
      form={form}
      label="Invite someone"
      act="Invite"
      pending={invite.isPending}
      error={unshown}
    >
      {(
        [
          ["display_name", "Name", "text"],
          ["email", "Email", "email"],
        ] as const
      ).map(([name, label, type]) => (
        <form.Field key={name} name={name}>
          {(field) => (
            <TextField
              id={`${id}-${name}`}
              label={label}
              type={type}
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              problem={problems[name]}
              aria-required
            />
          )}
        </form.Field>
      ))}
    </DialogForm>
  );
}
