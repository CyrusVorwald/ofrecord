import { operations } from "@ofrecord/schemas/operations";
import { Button } from "@ofrecord/ui/components/button";
import { FieldGroup } from "@ofrecord/ui/components/field";
import { useSuspenseQuery } from "@tanstack/react-query";
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { useProblems } from "@/components/settings/fields";
import { apple } from "@/components/shell/command-palette";
import { ValueControl } from "@/components/value-control";
import { focusShown } from "@/lib/focus";
import { fieldOfAttribute, formValues, type ValueField } from "@/lib/intake";
import { keys } from "@/lib/keys";
import { attributeList, type RecordRow } from "@/lib/tables";
import { useWrite } from "@/lib/writes";

export const useRecordFields = (objectId: string): ValueField[] =>
  useSuspenseQuery(attributeList({ object_id: objectId }))
    .data.items.filter((a) => !a.archived_at)
    .map(fieldOfAttribute);

/** New record's form, or Edit's, whose Save sends only the fields the reader changed. */
export function RecordForm({
  objectId,
  record,
  onDone,
}: {
  objectId: string;
  record?: RecordRow;
  onDone: (created?: string) => void;
}) {
  const id = useId();
  const fields = useRecordFields(objectId);
  const create = useWrite("create-record", { invalidates: [keys.lists("records")] });
  const save = useWrite("update-record", {
    invalidates: [keys.lists("records"), keys.lists("record-history"), keys.lists("cases")],
  });
  const write = record ? save : create;
  const { problems, unshown } = useProblems(
    write.error,
    fields.map((f) => [`values.${f.slug}`, `${id}-${f.slug}`]),
  );
  // The fields the reader changed, by name, an address's parts under its own.
  const dirty = useRef(new Set<string>());
  useEffect(() => focusShown(document.getElementById(`${id}-${fields[0]?.slug}`)), []);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const sent = formValues(fields, new FormData(event.currentTarget));
    if (!record)
      return create.mutate(
        { object_id: objectId, values: sent },
        { onSuccess: (made) => onDone(made.id) },
      );
    if (!dirty.current.size) return onDone();
    const values = Object.fromEntries([...dirty.current].map((slug) => [slug, sent[slug] ?? null]));
    save.mutate({ record_id: record.id, values }, { onSuccess: () => onDone() });
  };
  const byKeys = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Escape") onDone();
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    document.getElementById(`${id}-save`)?.click();
  };
  return (
    <form
      noValidate
      aria-label={record ? "Edit record" : "New record"}
      onSubmit={submit}
      onChange={(event) =>
        dirty.current.add((event.target as { name: string }).name.split(".")[0] ?? "")
      }
      onKeyDown={byKeys}
      className={record ? "flex flex-col gap-4" : "flex flex-col gap-4 rounded-lg border p-4"}
    >
      <FieldGroup>
        {fields.map((field) => (
          <ValueControl
            key={field.slug}
            field={record ? { ...field, self: record.id } : field}
            id={`${id}-${field.slug}`}
            problem={problems[`values.${field.slug}`]}
            value={record?.values[field.slug]}
          />
        ))}
      </FieldGroup>
      {unshown && <ErrorMessage error={unshown} />}
      <div className="flex gap-2">
        <CommandButton
          id={`${id}-save`}
          type="submit"
          aria-keyshortcuts={apple ? "Meta+Enter" : "Control+Enter"}
          touch
          pending={write.isPending}
          aria-describedby={record ? `${id}-confirmation` : undefined}
        >
          {record ? "Save" : "Create record"}
        </CommandButton>
        <Button variant="ghost" touch onClick={() => onDone()}>
          Cancel
        </Button>
      </div>
      {record && (
        <p id={`${id}-confirmation`} className="-mt-2 text-sm text-muted-foreground">
          {operations["update-record"].confirmation}
        </p>
      )}
    </form>
  );
}
