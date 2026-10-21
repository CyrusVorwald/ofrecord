import { Button } from "@ofrecord/ui/components/button";
import { FieldGroup } from "@ofrecord/ui/components/field";
import { useSuspenseQuery } from "@tanstack/react-query";
import { type FormEvent, type KeyboardEvent, useEffect, useId } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { useProblems } from "@/components/fields";
import { ValueControl } from "@/components/value-control";
import { focusShown } from "@/lib/focus";
import { fieldOfAttribute, formValues, type ValueField } from "@/lib/intake";
import { keys } from "@/lib/keys";
import { SEND_KEYS, sendKeys } from "@/lib/send-keys";
import { attributeList } from "@/lib/tables";
import { useWrite } from "@/lib/writes";

export const useRecordFields = (objectId: string): ValueField[] =>
  useSuspenseQuery(attributeList({ object_id: objectId }))
    .data.items.filter((a) => !a.archived_at)
    .map(fieldOfAttribute);

/** New record's form: a field per attribute, not archived, in the order they were made. */
export function RecordForm({
  objectId,
  onDone,
}: {
  objectId: string;
  onDone: (created?: string) => void;
}) {
  const id = useId();
  const fields = useRecordFields(objectId);
  const create = useWrite("create-record", { invalidates: [keys.lists("records")] });
  const { problems, unshown } = useProblems(
    create.error,
    fields.map((f) => [`values.${f.slug}`, `${id}-${f.slug}`]),
  );
  useEffect(() => focusShown(document.getElementById(`${id}-${fields[0]?.slug}`)), []);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = formValues(fields, new FormData(event.currentTarget));
    create.mutate({ object_id: objectId, values }, { onSuccess: (made) => onDone(made.id) });
  };
  const sendByKeys = sendKeys(`${id}-save`);
  const byKeys = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Escape") onDone();
    sendByKeys(event);
  };
  return (
    <form
      noValidate
      aria-label="New record"
      onSubmit={submit}
      onKeyDown={byKeys}
      className="flex flex-col gap-4 rounded-lg border p-4"
    >
      <FieldGroup>
        {fields.map((field) => (
          <ValueControl
            key={field.slug}
            field={field}
            id={`${id}-${field.slug}`}
            problem={problems[`values.${field.slug}`]}
          />
        ))}
      </FieldGroup>
      {unshown && <ErrorMessage error={unshown} />}
      <div className="flex gap-2">
        <CommandButton
          id={`${id}-save`}
          type="submit"
          aria-keyshortcuts={SEND_KEYS}
          touch
          pending={create.isPending}
        >
          Create record
        </CommandButton>
        <Button variant="ghost" touch onClick={() => onDone()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
