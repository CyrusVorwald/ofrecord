import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { useId, useRef } from "react";
import { AnchoredForm } from "@/components/anchored-form";
import { ValueControl } from "@/components/value-control";
import { ApiError, apiFetch, type Input, type Output } from "@/lib/api";
import { formValues, type ValueField } from "@/lib/intake";
import { keys } from "@/lib/keys";
import { useOnline } from "@/lib/online";
import type { RecordRow } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useUndoableWrite } from "@/lib/writes";

type Names = { one: string; many: string };

/** "5 purchase requests", "1 party". */
export const counted = (n: number, names: Names) =>
  `${n} ${(n === 1 ? names.one : names.many).toLowerCase()}`;

/**
 * What the change will do, as its dry run answers it (records-lists RL-7): how many it changes and
 * the open cases it re-checks, and why any is left as it is, so the reader knows before they send.
 */
export function previewLine(
  preview: Output<"update-records"> | undefined,
  n: number,
  names: Names,
): string | undefined {
  if (!preview) return undefined;
  const changed = n - preview.refused.length;
  const first = preview.refused[0];
  const left = first
    ? ` ${preview.refused.length} of ${n} can't change: ${first.issues[0]?.message ?? first.message}`
    : "";
  if (changed === 0) return left.trim();
  const { count, any } = preview.rechecks;
  const rechecks = !any
    ? "No open case uses them."
    : count === null
      ? "It re-checks the open cases that use them."
      : `It re-checks ${count === 1 ? "1 open case" : `${count} open cases`}.`;
  return `Changing ${counted(changed, names)}. ${rechecks}${left}`;
}

/** The change sent to each record: the one value, and nothing else. */
const changeOf = (records: readonly RecordRow[], slug: string, value: unknown) =>
  records.map((r) => ({ record_id: r.id, values: { [slug]: value ?? null } }));

/**
 * One attribute set on every record selected (records-lists RL-7), as HubSpot's "Bulk edit 2
 * records" asks the property and then its value: two fields in a layer above the selection bar's
 * Edit, the attribute and then its value in the control the record's page edits it with, and what
 * the change will do, read from its dry run. Server-confirmed, since it re-checks open cases: the
 * toast comes with the answer and its Undo sends each record's earlier value, refused for a record
 * someone changed since.
 */
export function RecordBulkEdit({
  open,
  onOpenChange,
  anchor,
  records,
  fields,
  chosen,
  names,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The selection bar's Edit, which the layer opens above and gives focus back to. */
  anchor: { current: HTMLElement | null };
  records: readonly RecordRow[];
  /** The attributes it may set: not archived, and a unique one only on one record (the server's rule). */
  fields: readonly ValueField[];
  /** The attribute it opens on, from the palette's "Set Urgent…". */
  chosen?: string | undefined;
  names: Names;
}) {
  const id = useId();
  const body = useRef<HTMLDivElement>(null);
  const online = useOnline();
  const settable = fields;
  const first = chosen ?? settable[0]?.slug ?? "";
  const form = useForm({
    defaultValues: { attribute: first, value: undefined as unknown },
    onSubmit: ({ value }) => {
      if (!value.attribute) return;
      // The value as the control holds it now, which a checkbox's own press may not have told yet.
      const held = current();
      write.mutate(
        { records: changeOf(records, value.attribute, held === undefined ? value.value : held) },
        { onSuccess: () => onOpenChange(false) },
      );
    },
  });
  const slug = useStore(form.store, (s) => s.values.attribute);
  const value = useStore(form.store, (s) => s.values.value);
  const field = settable.find((f) => f.slug === slug);
  const label = field?.label ?? "";
  // The values each record held as the change was sent, for its Undo.
  const was = useRef(new Map<string, unknown>());
  const write = useUndoableWrite("update-records", {
    invalidates: [keys.lists("records"), keys.lists("record-history"), keys.lists("cases")],
    undo: (input, output) => {
      const attribute = Object.keys(input.records[0]?.values ?? {})[0] ?? "";
      const n = output.items.length;
      if (output.refused.length)
        say(
          `${counted(output.refused.length, names)} not changed: ${output.refused[0]?.message ?? ""}`,
        );
      if (!n) return undefined;
      return {
        title: `Changed ${label} of ${counted(n, names)}`,
        revert: (send) =>
          send("update-records", {
            records: output.items.map((r) => ({
              record_id: r.id,
              values: { [attribute]: was.current.get(r.id) ?? null },
              expected: { [attribute]: r.values[attribute] ?? null },
            })),
          }),
      };
    },
  });
  const input: Input<"update-records"> | null = field
    ? { records: changeOf(records, field.slug, value) }
    : null;
  const preview = useQuery({
    queryKey: keys.recordsPreview(input ?? {}),
    queryFn: ({ signal }) =>
      apiFetch("update-records", input as Input<"update-records">, { dryRun: true, signal }),
    enabled: open && online && input !== null && value !== undefined,
    retry: false,
  });
  /** What the value's control holds, read from the form; nothing before it is drawn. */
  function current(): unknown {
    const element = body.current?.closest("form");
    if (!element || !field) return undefined;
    return formValues([field], new FormData(element))[field.slug] ?? null;
  }
  // The value's control is read from the form once its change has landed (a checkbox tells its
  // hidden input after the press); the attribute's is the form's own, so a change of attribute is
  // never read here, where it would draw the old one back.
  const read = (event: { target: EventTarget }) => {
    if ((event.target as Element).id === `${id}-attribute`) return;
    setTimeout(() => {
      const held = current();
      if (held !== undefined) form.setFieldValue("value", held);
    });
  };
  const problem =
    preview.error instanceof ApiError
      ? (preview.error.issues?.find((i) => i.path.at(-1) === slug)?.message ??
        preview.error.message)
      : undefined;
  const line = value === undefined ? undefined : previewLine(preview.data, records.length, names);
  return (
    <AnchoredForm
      open={open}
      // Each opening is a new layer, as the selection mounts it afresh.
      onOpenChange={onOpenChange}
      anchor={anchor}
      side="top"
      title={`Edit ${counted(records.length, names)}`}
      act={`Change ${counted(records.length, names)}`}
      pending={write.isPending}
      error={write.error}
      form={{
        handleSubmit: () => {
          for (const r of records) was.current.set(r.id, r.values[slug] ?? null);
          return form.handleSubmit();
        },
      }}
      initialFocus={() => document.getElementById(chosen ? `${id}-value` : `${id}-attribute`)}
    >
      <div ref={body} className="flex flex-col gap-3" onInput={read} onChange={read}>
        <form.Field name="attribute">
          {(attribute) => (
            <Field>
              <FieldLabel htmlFor={`${id}-attribute`}>Attribute</FieldLabel>
              <NativeSelect
                id={`${id}-attribute`}
                value={attribute.state.value}
                onChange={(event) => {
                  attribute.handleChange(event.target.value);
                  form.setFieldValue("value", undefined);
                }}
                className="w-full max-md:h-11"
              >
                {settable.map((f) => (
                  <NativeSelectOption key={f.slug} value={f.slug}>
                    {f.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          )}
        </form.Field>
        {field && (
          <ValueControl
            key={field.slug}
            field={{ ...field, required: false }}
            id={`${id}-value`}
            problem={problem}
          />
        )}
        <p aria-live="polite" className="min-h-5 text-sm text-muted-foreground">
          {preview.isFetching ? "Checking what this changes" : line}
        </p>
      </div>
    </AnchoredForm>
  );
}
