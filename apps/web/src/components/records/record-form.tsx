import { Button } from "@ofrecord/ui/components/button";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { FieldGroup } from "@ofrecord/ui/components/field";
import { useForm, useStore } from "@tanstack/react-form";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { ErrorMessage } from "@/components/error-message";
import { Check, useProblems } from "@/components/fields";
import { InlineConfirm } from "@/components/inline-confirm";
import { textLink } from "@/components/tab-link";
import { ValueControl } from "@/components/value-control";
import { focusShown } from "@/lib/focus";
import { fieldOfAttribute, formValues, type ValueField } from "@/lib/intake";
import { keys } from "@/lib/keys";
import { namingAttribute } from "@/lib/record-display";
import {
  changedKeys,
  createsMore,
  draftOf,
  fieldOrder,
  keepDraft,
  type RecordValues,
  setCreatesMore,
} from "@/lib/record-draft";
import { SEND_KEYS, sendKeys } from "@/lib/send-keys";
import { attributeList, type DataObject } from "@/lib/tables";
import { useWrite } from "@/lib/writes";

export const useRecordFields = (objectId: string): ValueField[] =>
  useSuspenseQuery(attributeList({ object_id: objectId }))
    .data.items.filter((a) => !a.archived_at)
    .map(fieldOfAttribute);

/**
 * New record's form (wave 7, OR-9), as Attio's create dialog: the attributes a record must have
 * and the one that names it first, the rest under More fields; Create record, Cmd or Ctrl with
 * Enter; and Create more, which keeps the form open for the next one and says which was made.
 * Escape and Cancel close it and keep what was typed for the next New record; Discard alone
 * empties it, asked first. The form's values are TanStack Form's, read from its fields as they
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
  const [made, setMade] = useState<{ id: string; name: string } | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [foldOpen, setFoldOpen] = useState(() =>
    more.some((f) => draftOf(object.id)[f.slug] !== undefined),
  );
  const create = useWrite("create-record", { invalidates: [keys.lists("records")] });
  const [sent, setSent] = useState<RecordValues>({});
  const form = useForm({
    defaultValues: { values: draftOf(object.id), more: createsMore(object.id) },
    onSubmit: ({ value }) => {
      setSent(value.values);
      setMade(null);
      create.mutate(
        { object_id: object.id, values: value.values },
        {
          onSuccess: (row) => {
            keepDraft(object.id, {});
            if (!value.more) return onDone(row.id);
            setMade({ id: row.id, name: row.title ?? object.name });
            form.reset({ values: {}, more: true });
            setSent({});
            setRound((n) => n + 1);
          },
        },
      );
    },
  });
  /** The fields' values as they stand, into the form's state. */
  const read = () => {
    const values = element.current ? formValues(fields, new FormData(element.current)) : {};
    form.setFieldValue("values", values);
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
    keepDraft(object.id, read());
    onDone();
  };
  const sendByKeys = sendKeys(`${id}-save`);
  const byKeys = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      close();
    }
    sendByKeys(event);
  };
  const control = (field: ValueField) => (
    <ValueControl
      key={`${round}-${field.slug}`}
      field={field}
      id={`${id}-${round}-${field.slug}`}
      value={draftOf(object.id)[field.slug]}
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
        read();
        void form.handleSubmit();
      }}
      onInput={read}
      onChange={read}
      onKeyDown={byKeys}
      className="flex flex-col gap-4 rounded-lg border p-4"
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
      {discarding ? (
        <InlineConfirm
          text={`Discard this ${object.name.toLowerCase()}? What you typed is not kept.`}
          action="Discard"
          onConfirm={() => {
            keepDraft(object.id, {});
            form.reset({ values: {}, more: form.state.values.more });
            setSent({});
            setDiscarding(false);
            setRound((n) => n + 1);
          }}
          onCancel={() => {
            setDiscarding(false);
            focusShown(document.getElementById(`${id}-discard`));
          }}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <CommandButton
            id={`${id}-save`}
            type="submit"
            aria-keyshortcuts={SEND_KEYS}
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
            <form.Field name="more">
              {(field) => (
                <Check
                  id={`${id}-more`}
                  label="Create more"
                  checked={field.state.value}
                  onChange={(on) => {
                    field.handleChange(on);
                    setCreatesMore(object.id, on);
                  }}
                />
              )}
            </form.Field>
          </div>
        </div>
      )}
    </form>
  );
}
