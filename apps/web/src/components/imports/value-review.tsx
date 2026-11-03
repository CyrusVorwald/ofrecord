import { Button } from "@ofrecord/ui/components/button";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { AnchoredForm } from "@/components/anchored-form";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { problemAt } from "@/components/fields";
import { ValueControl } from "@/components/value-control";
import { type ImportJob, importOptions } from "@/lib/imports";
import { fieldOfAttribute, formValues } from "@/lib/intake";
import { keys } from "@/lib/keys";
import { uniqueId } from "@/lib/process-draft";
import { attributeList } from "@/lib/tables";
import { useWrite } from "@/lib/writes";

type Value = ImportJob["values"][number];
type Attribute = ReturnType<typeof useAttributes>[number];

const useAttributes = (objectId: string) =>
  useSuspenseQuery(attributeList({ object_id: objectId })).data.items;

/**
 * The review of a file's values in place (wave 7, OR-7; Attio's Review values): each column whose
 * cells a lookup reads (a choice, a record, a person, a date) or that holds a value it cannot read,
 * each distinct value with how many rows hold it and what it imports as. A value is fixed once for
 * every row holding it (`review-import`), as Attio keys its overrides by the value; a choice the
 * file names that the attribute lacks may be added to it by whoever manages definitions.
 */
export function ValueReview({
  job,
  objectId,
  mayAddOption,
}: {
  job: ImportJob;
  objectId: string;
  mayAddOption: boolean;
}) {
  const id = useId();
  const attributes = useAttributes(objectId);
  const columns = job.value_totals.flatMap((t) => {
    const slug = job.columns[t.column]?.attribute;
    const attribute = attributes.find((a) => a.slug === slug);
    const values = job.values.filter((v) => v.column === t.column);
    return attribute && values.length ? [{ ...t, attribute, values }] : [];
  });
  if (!columns.length) return null;
  return (
    <section aria-labelledby={`${id}-values`} className="flex min-w-0 flex-col gap-3">
      <h2 id={`${id}-values`} className="font-medium">
        Values
      </h2>
      <p className="text-sm text-pretty text-muted-foreground">
        Each value as the file writes it, and what it imports as. A choice here holds for every row
        with that value.
      </p>
      {columns.map((c) => (
        <ColumnValues
          key={c.column}
          job={job}
          column={c}
          name={job.columns[c.column]?.name ?? ""}
          mayAddOption={mayAddOption}
        />
      ))}
    </section>
  );
}

/**
 * One column's values, open at first while one cannot be read and has no choice, and then as the
 * person leaves it, so a choice that settles the last never folds it away under them.
 */
function ColumnValues({
  job,
  column: c,
  name,
  mayAddOption,
}: {
  job: ImportJob;
  column: { column: number; distinct: number; attribute: Attribute; values: Value[] };
  name: string;
  mayAddOption: boolean;
}) {
  const [open, setOpen] = useState(() => c.values.some((v) => v.problem && !v.override));
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="rounded-lg border px-3 py-2"
    >
      <summary className="cursor-pointer font-medium max-md:min-h-11 max-md:py-2">
        {name} → {c.attribute.name}
        <span className="font-normal text-muted-foreground">
          {" · "}
          {c.distinct === c.values.length
            ? `${c.distinct} ${c.distinct === 1 ? "value" : "values"}`
            : `the ${c.values.length} values on the most rows, of ${c.distinct}`}
        </span>
      </summary>
      <ul className="mt-2 flex flex-col divide-y">
        {c.values.map((v) => (
          <ValueRow
            key={v.raw}
            job={job}
            value={v}
            attribute={c.attribute}
            mayAddOption={mayAddOption}
          />
        ))}
      </ul>
    </details>
  );
}

/** What one value imports as, in words: the person's choice, else the reading, else why it cannot. */
function readsAs(v: Value, attribute: Attribute): { text: string; problem: boolean } {
  if (v.override && "skip" in v.override) return { text: "Not imported", problem: false };
  if (v.override) {
    const chosen = (v.override as { value: { option_id?: string } }).value;
    const options = (attribute.config as { options?: { id: string; label: string }[] }).options;
    const label = options?.find((o) => o.id === chosen?.option_id)?.label;
    return { text: `Imports as ${label ?? "your choice"}`, problem: false };
  }
  if (v.problem) return { text: v.problem, problem: true };
  return { text: v.reads_as ?? "", problem: false };
}

function ValueRow({
  job,
  value,
  attribute,
  mayAddOption,
}: {
  job: ImportJob;
  value: Value;
  attribute: Attribute;
  mayAddOption: boolean;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const [choosing, setChoosing] = useState(false);
  const review = useWrite("review-import", { invalidates: [] });
  const addOption = useWrite("update-attribute", {
    invalidates: [keys.lists("attributes"), importOptions(job.id).queryKey],
  });
  const field = { ...fieldOfAttribute(attribute), required: false, label: attribute.name };
  const send = (choice: { value?: unknown; skip?: boolean }) =>
    review.mutate(
      { import_id: job.id, column: value.column, raw: value.raw, ...choice },
      {
        onSuccess: (planned) => {
          queryClient.setQueryData(importOptions(job.id).queryKey, planned);
          setChoosing(false);
        },
      },
    );
  const chosen = (form: HTMLFormElement) => ({
    value: formValues([field], new FormData(form))[field.slug] ?? null,
  });
  const options = (attribute.config as { options?: { id: string; label: string }[] }).options ?? [];
  const lacksOption =
    mayAddOption && value.problem && ["select", "multi_select"].includes(attribute.type);
  const add = () =>
    addOption.mutate({
      attribute_id: attribute.id,
      config: {
        ...attribute.config,
        options: [
          ...options,
          {
            id: uniqueId(
              "option",
              options.map((o) => o.id),
            ),
            label: value.raw,
          },
        ],
      },
    });
  const said = readsAs(value, attribute);
  return (
    <li className="flex flex-col gap-2 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-medium">{value.raw}</span>
        <span className="text-muted-foreground">
          {value.rows === 1 ? "1 row" : `${value.rows.toLocaleString("en-GB")} rows`}
        </span>
        <span className={said.problem ? "text-destructive" : "text-muted-foreground"}>
          {said.text}
        </span>
        <span className="ml-auto flex flex-wrap gap-2">
          {lacksOption && (
            <CommandButton
              size="sm"
              variant="ghost"
              touch
              write={addOption}
              showError={false}
              onClick={add}
            >
              Add option {value.raw}
            </CommandButton>
          )}
          {value.override ? (
            <CommandButton
              size="sm"
              variant="ghost"
              touch
              write={review}
              showError={false}
              onClick={() => send({})}
            >
              Clear choice
            </CommandButton>
          ) : (
            // What it imports as is chosen beside Choose, never in a form opened under the row
            // (wave 7, CT-2): one value, then Import as this.
            <AnchoredForm
              open={choosing}
              onOpenChange={setChoosing}
              trigger={
                <Button size="sm" variant="outline" touch>
                  Choose
                </Button>
              }
              title={`What ${value.raw} imports as`}
              act="Import as this"
              pending={review.isPending}
              error={problemAt(review.error, "value") ? null : review.error}
              form={{
                handleSubmit: () => {
                  const form = document.getElementById(`${id}-value`)?.closest("form");
                  if (form) send(chosen(form));
                },
              }}
            >
              <div
                // After a refused choice, each change is checked again as it is made.
                onChange={(event) => {
                  const form = event.currentTarget.closest("form");
                  if (review.error && form) send(chosen(form));
                }}
                className="flex flex-col gap-3"
              >
                <ValueControl
                  field={field}
                  id={`${id}-value`}
                  problem={problemAt(review.error, "value")}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  touch
                  className="self-start"
                  onClick={() => send({ skip: true })}
                >
                  Don't import
                </Button>
              </div>
            </AnchoredForm>
          )}
        </span>
      </div>
      {addOption.error && <ErrorMessage error={addOption.error} />}
    </li>
  );
}
