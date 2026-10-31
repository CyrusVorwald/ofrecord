import { Button } from "@ofrecord/ui/components/button";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { FieldGroup } from "@ofrecord/ui/components/field";
import { useForm, useStore } from "@tanstack/react-form";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { ErrorMessage } from "@/components/error-message";
import { Check, useProblems } from "@/components/fields";
import { textLink } from "@/components/tab-link";
import { ValueControl } from "@/components/value-control";
import { valueChecksOrNothing } from "@/lib/api";
import { focusShown } from "@/lib/focus";
import { uuidv7 } from "@/lib/ids";
import { fieldOfAttribute, formValues, type ValueField } from "@/lib/intake";
import { keptIntake, keptText, tooLong } from "@/lib/kept-intake";
import { keys } from "@/lib/keys";
import { namingAttribute } from "@/lib/record-display";
import { changedKeys, fieldOrder, type RecordValues } from "@/lib/record-draft";
import { onSendKey, SEND_KEY } from "@/lib/send-keys";
import { attributeList, type DataObject } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useUnsentText } from "@/lib/unsent";
import { useWrite } from "@/lib/writes";

/** Where New record's values are kept unsent on an Object (review S4). */
const NEW_PLACE = "new";

export const useRecordFields = (objectId: string): ValueField[] =>
  useSuspenseQuery(attributeList({ object_id: objectId }))
    .data.items.filter((a) => !a.archived_at)
    .map(fieldOfAttribute);

/**
 * New record's form (wave 7, OR-9), as Attio's create dialog: the attributes a record must have
 * and the one that names it first, the rest under More fields; Create record, Cmd or Ctrl with
 * Enter; and Create more, which keeps the form open for the next one and says which was made.
 * Escape and Cancel close it and keep what was typed for the next New record, on the server as the
 * reader's unsent words; Discard alone empties it, asked first. The form's values are TanStack Form's, read from its fields as they
 * change; the server's contract checks them, each problem at its field until that field changes.
 */
export function RecordForm({
  object,
  projectSlug,
  onDone,
}: {
  object: DataObject;
  projectSlug: string;
  /** Closes the form, with the record made when Create more is off. */
  onDone: (created?: string) => void;
}) {
  const id = useId();
  const element = useRef<HTMLFormElement>(null);
  const attributes = useSuspenseQuery(attributeList({ object_id: object.id })).data.items;
  const fields = useRecordFields(object.id);
  const { lead, more } = fieldOrder(fields, namingAttribute(object, attributes)?.slug);
  // Each Create more starts the fields afresh, as they hold what is typed themselves.
  const [round, setRound] = useState(0);
  // Kept on the server as unsent words for the reader alone (review S4), so a reload, another tab,
  // or another device opens New record with what was typed; drawn again as it arrives while
  // nothing has been typed here.
  const typed = useRef(false);
  const [draft, setDraft] = useState<RecordValues>({});
  // The form's own state takes a draft read after it opened, so Discard offers to empty it too.
  const filled = useRef<(values: RecordValues) => void>(undefined);
  const unsent = useUnsentText({ object_id: object.id }, NEW_PLACE, (body) => {
    if (typed.current) return;
    const values = keptIntake(body).values;
    setDraft(values);
    filled.current?.(values);
    setRound((n) => n + 1);
  });
  const [kept] = useState(() => keptIntake(unsent.text).values);
  const [defaultValues] = useState(() => ({ values: kept }));
  // Create more is the reader's choice for this opening of the form, not a value it sends.
  const [creatingMore, setCreatingMore] = useState(false);
  const shownDraft = round === 0 ? kept : draft;
  // One key for each round of the form, so a second press or a retry is the same write, which
  // the server answers once: a double press makes one record (review S5).
  const roundKey = useRef(uuidv7());
  const [made, setMade] = useState<{ id: string; name: string } | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [foldOpen, setFoldOpen] = useState(() => more.some((f) => kept[f.slug] !== undefined));
  const create = useWrite("create-record", { invalidates: [keys.lists("records")] });
  const [sent, setSent] = useState<RecordValues>({});
  /** Empties the form for its next round: the fields drawn afresh, nothing kept, a new key. */
  const empty = () => {
    unsent.clear();
    typed.current = false;
    setDraft({});
    form.reset({ values: {} });
    setSent({});
    setRound((n) => n + 1);
    roundKey.current = uuidv7();
  };
  const form = useForm({
    // One object for the form's life: TanStack Form resets to a new default object it is given.
    defaultValues,
  });
  useEffect(() => {
    filled.current = (values) => form.setFieldValue("values", values);
  }, [form]);
  /**
   * Sends the round's values as the form's state holds them, with the round's one key. They are
   * checked first as the server stores them (`recordValueIssues`, each Attribute not set taking
   * its default), and refused at once with every problem; the server's dry run adds what only it
   * finds, a taken unique value (owner, 24 October).
   */
  const send = async () => {
    const values = read();
    setSent(values);
    setMade(null);
    // Without its checks (a chunk that cannot load), the form sends, and the server checks it.
    const checks = await valueChecksOrNothing();
    const problems = checks
      ? checks.recordValueIssues(attributes, checks.withDefaults(attributes, values))
      : [];
    create.mutate(
      { object_id: object.id, values },
      {
        // The server's answer is final for this round's values; the next send is a new write.
        onError: () => {
          roundKey.current = uuidv7();
        },
        onSuccess: (row) => {
          // A default the check refuses was left out, said in a sentence (review R2-N8).
          if (row.defaults_left_out?.length)
            say(
              `${row.title ?? object.name} was made without a default. ${row.defaults_left_out
                .map((d) => d.why)
                .join(" ")}`,
            );
          if (!creatingMore) {
            unsent.clear();
            return onDone(row.id);
          }
          setMade({ id: row.id, name: row.title ?? object.name });
          empty();
        },
      },
      roundKey.current,
      problems,
    );
  };
  /** The fields' values as they stand, into the form's state, and kept unsent on the server. */
  const read = () => {
    const values = element.current ? formValues(fields, new FormData(element.current)) : {};
    form.setFieldValue("values", values);
    const text = keptText(values);
    if (!tooLong(text)) unsent.keep(text);
    return values;
  };
  const values = useStore(form.store, (state) => state.values.values);
  // A problem stands at its field until the field changes after the answer that named it.
  const changed = new Set(changedKeys(values, sent));
  const { problems, unshown } = useProblems(
    create.error,
    fields.map((f) => [`values.${f.slug}`, `${id}-${round}-${f.slug}`]),
  );
  const problemOf = (slug: string) => (changed.has(slug) ? undefined : problems[`values.${slug}`]);
  const folded = more.some((f) => problemOf(f.slug));
  const first = `${id}-${round}-${lead[0]?.slug}`;
  // Focus goes to the first field as the form opens and as each Create more starts it again.
  useEffect(() => focusShown(document.getElementById(first)), [first]);
  const close = () => {
    read();
    onDone();
  };
  const sendByKeys = onSendKey(`${id}-save`);
  const byKeys = (event: KeyboardEvent<HTMLFormElement>) => {
    // Escape is the dialog's: it closes it, and what was typed is kept as it was typed.
    sendByKeys(event);
  };
  const control = (field: ValueField) => (
    <ValueControl
      key={`${round}-${field.slug}`}
      field={field}
      id={`${id}-${round}-${field.slug}`}
      value={shownDraft[field.slug]}
      problem={problemOf(field.slug)}
    />
  );
  const holds = Object.keys(values).length > 0;
  return (
    <form
      ref={element}
      noValidate
      aria-label={`New ${object.name.toLowerCase()}`}
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
      onInput={() => {
        typed.current = true;
        read();
      }}
      onChange={read}
      onKeyDown={byKeys}
      className="flex flex-col gap-4"
    >
      <FieldGroup>{lead.map(control)}</FieldGroup>
      {more.length > 0 && (
        <Collapsible
          open={foldOpen || folded}
          onOpenChange={setFoldOpen}
          className="flex flex-col gap-4"
        >
          <DisclosureTrigger>More fields ({more.length})</DisclosureTrigger>
          {/* Kept in the form while closed, so what was typed there is sent and kept. */}
          <CollapsibleContent keepMounted>
            <FieldGroup>{more.map(control)}</FieldGroup>
          </CollapsibleContent>
        </Collapsible>
      )}
      {unshown && <ErrorMessage error={unshown} />}
      {made && (
        <p role="status" className="text-sm">
          Created{" "}
          <Link
            to="/projects/$projectSlug/objects/$objectSlug/records/$recordId"
            params={{ projectSlug, objectSlug: object.slug, recordId: made.id }}
            className={textLink}
          >
            {made.name}
          </Link>
        </p>
      )}
      {/* Over the New record dialog: Escape closes this question alone. */}
      <ConfirmDialog
        open={discarding}
        title={`Discard this ${object.name.toLowerCase()}?`}
        text="What you typed is not kept."
        action="Discard"
        finalFocus={() =>
          document.getElementById(`${id}-discard`) ?? document.getElementById(first)
        }
        onConfirm={() => {
          empty();
          setDiscarding(false);
        }}
        onCancel={() => setDiscarding(false)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <CommandButton
          id={`${id}-save`}
          type="submit"
          aria-keyshortcuts={SEND_KEY.aria}
          touch
          pending={create.isPending}
        >
          Create record
        </CommandButton>
        <Button variant="ghost" touch aria-keyshortcuts="Escape" onClick={close}>
          Cancel
        </Button>
        {holds && (
          <Button
            id={`${id}-discard`}
            variant="ghost"
            touch
            className="text-destructive"
            onClick={() => setDiscarding(true)}
          >
            Discard
          </Button>
        )}
        <div className="max-md:basis-full md:ml-auto">
          <Check
            id={`${id}-more`}
            label="Create more"
            checked={creatingMore}
            onChange={setCreatingMore}
          />
        </div>
      </div>
    </form>
  );
}
