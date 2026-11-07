import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { useId, useRef } from "react";
import { AnchoredForm } from "@/components/anchored-form";
import { ValueControl } from "@/components/value-control";
import { useRested } from "@/hooks/use-rested";
import { ApiError, apiFetch, type Input, type Output } from "@/lib/api";
import { SEARCH_MS } from "@/lib/case-list";
import { counted, countedNames, grouped, noun } from "@/lib/format";
import { formValues, type ValueField } from "@/lib/intake";
import { keys, readFreshness } from "@/lib/keys";
import { useOnline } from "@/lib/online";
import type { RecordRow } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useUndoableWrite } from "@/lib/writes";

type Names = { one: string; many: string };

/** "5 purchase requests", "1 party". */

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
  // Those already holding the value are not changed, and are not counted as changing (N2).
  const changed = preview.items.filter((r) => r.changed.length > 0).length;
  const first = preview.refused[0];
  const left = first
    ? ` ${preview.refused.length} of ${n} can't change: ${first.issues[0]?.message ?? first.message}`
    : "";
  const holding = n - preview.refused.length - changed;
  const same =
    holding > 0 ? ` ${grouped(holding)} already ${noun(holding, "holds", "hold")} it.` : "";
  if (changed === 0) return `Nothing to change.${same}${left}`;
  const { count, any } = preview.rechecks;
  const rechecks = !any
    ? "No open case uses them."
    : count === null
      ? "It re-checks the open cases that use them."
      : `It re-checks ${counted(count, "open case")}.`;
  return `Changing ${countedNames(changed, names)}. ${rechecks}${same}${left}`;
}

/**
 * What an Undo of a bulk edit says when it could not put every record back (review S3): how
 * many it did, and each record it left with the server's sentence, by the record's name.
 */
export function undoneLine(
  answer: Output<"update-records">,
  asked: number,
  nameOf: (recordId: string) => string,
): string | undefined {
  if (!answer.refused.length) return undefined;
  const back = answer.items.length;
  const why = answer.refused.map((r) => `${nameOf(r.record_id)}: ${r.message}`).join(" ");
  return `${back === 0 ? "None" : back} of ${asked} put back. ${why}`;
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
  const nameOf = (recordId: string) => records.find((r) => r.id === recordId)?.title ?? names.one;
  const write = useUndoableWrite("update-records", {
    invalidates: [keys.lists("records"), keys.lists("record-history"), keys.lists("cases")],
    undo: (_input, output) => {
      const moved = output.items.filter((r) => r.changed.length > 0);
      if (output.refused.length)
        say(
          `${countedNames(output.refused.length, names)} not changed: ${output.refused
            .map((r) => `${nameOf(r.record_id)}: ${r.message}`)
            .join(" ")}`,
        );
      if (!moved.length) return undefined;
      return {
        title: `Changed ${label} of ${countedNames(moved.length, names)}`,
        // Each record's value as the server read it before the change, never the list's copy,
        // refused for a record someone changed since; the ones it leaves are said by name (S3).
        revert: async (send) => {
          const sent = {
            records: moved.map((r) => ({
              record_id: r.id,
              values: Object.fromEntries(r.changed.map((k) => [k, r.previous[k] ?? null])),
              expected: Object.fromEntries(r.changed.map((k) => [k, r.values[k] ?? null])),
            })),
          };
          // Every record refused: none put back, each named with why, never one sentence alone.
          const answer = await send("update-records", sent).catch((error: unknown) => {
            if (!(error instanceof ApiError) || !error.refusedRecords?.length || moved.length < 2)
              throw error;
            return { items: [], refused: error.refusedRecords, rechecks: { any: false, count: 0 } };
          });
          // What it left is said instead of "Undone:", which would claim every record went back.
          const left = undoneLine(answer, moved.length, nameOf);
          if (!left) return true;
          say(left);
          return false;
        },
      };
    },
  });
  const input: Input<"update-records"> | null = field
    ? { records: changeOf(records, field.slug, value) }
    : null;
  // The dry run waits for typing to rest, as a search does, so a word typed is one dry run, never
  // one a key (review S2); while it waits the line says it is checking.
  const asked = input && value !== undefined ? JSON.stringify(input) : "";
  const rested = useRested(asked, SEARCH_MS);
  const settled = rested === asked && asked !== "";
  const preview = useQuery({
    queryKey: keys.recordsPreview(settled ? (JSON.parse(rested) as Input<"update-records">) : {}),
    staleTime: readFreshness.recordsPreview.ms,
    queryFn: ({ signal }) =>
      apiFetch("update-records", JSON.parse(rested) as Input<"update-records">, {
        dryRun: true,
        signal,
      }),
    enabled: open && online && settled,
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
      title={`Edit ${countedNames(records.length, names)}`}
      act={`Change ${countedNames(records.length, names)}`}
      pending={write.isPending}
      error={write.error}
      form={{
        handleSubmit: () => form.handleSubmit(),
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
                className="w-full pointer-coarse:h-11"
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
          {preview.isFetching || (asked !== "" && !settled) ? "Checking what this changes" : line}
        </p>
      </div>
    </AnchoredForm>
  );
}
