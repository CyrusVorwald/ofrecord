import type { Literal, Requirement } from "@ofrecord/schemas";
import { numericAttributeTypes } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import { FieldLegend, FieldSet } from "@ofrecord/ui/components/field";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import { AddButton } from "@/components/card-stack";
import { FieldProblem } from "@/components/field-problem";
import { Select, TextField } from "@/components/settings/fields";
import {
  applicabilityOf,
  type Comparison,
  type Condition,
  conditionsOf,
} from "@/lib/process-draft";
import { attributeList } from "@/lib/tables";
import type { Editing } from "./part-card";

const numeric = new Set<string>(numericAttributeTypes);
const comparisons: [Comparison, string][] = [
  ["is", "is"],
  [">=", "is at least"],
  [">", "is more than"],
  ["<=", "is at most"],
  ["<", "is less than"],
];

/** A typed value as it is sent: a number where it reads as one, else the text as typed. */
const typed = (text: string): Literal =>
  text.trim() !== "" && !Number.isNaN(Number(text)) ? Number(text) : text;
type Option = { id: string; label: string };
const yesNo: Option[] = [
  { id: "true", label: "Yes" },
  { id: "false", label: "No" },
];
const optionsOf = (attribute: { config: Record<string, unknown> } | undefined) =>
  (attribute?.config.options ?? []) as Option[];
/** The values a test of `attribute` chooses among: yes or no, its options, or none to type. */
const choicesOf = (attribute: { type: string; config: Record<string, unknown> } | undefined) =>
  attribute?.type === "checkbox"
    ? yesNo
    : attribute?.type === "select"
      ? optionsOf(attribute)
      : undefined;

/**
 * When a requirement applies, as tests joined by "and", each naming one attribute, a comparison,
 * and a value, labelled on the first row alone; an applicability these cannot express is shown as
 * the report explains it and kept as it is.
 */
export function Applicability({
  id,
  requirement,
  editing,
  problem,
  onChange,
}: {
  id: string;
  requirement: Requirement;
  editing: Editing;
  problem: string | undefined;
  onChange: (appliesWhen: Requirement["appliesWhen"]) => void;
}) {
  const attributes = useSuspenseQuery(
    attributeList({ object_id: editing.objectId, process_id: editing.processId }),
  ).data.items.filter((a) => !a.archived_at);
  const conditions = conditionsOf(requirement);
  if (!conditions) {
    const explained = editing.findings.find(
      (f) => f.code === "applicability-explained" && f.requirementIds?.includes(requirement.id),
    );
    return (
      <div className="flex flex-col gap-1 md:col-span-2">
        <p className="font-medium">Applies when</p>
        {explained && <p>{explained.message}</p>}
        <p className="text-muted-foreground">When it applies is edited through the API.</p>
      </div>
    );
  }
  const set = (i: number, condition: Condition | null) =>
    onChange(
      applicabilityOf(
        condition
          ? conditions.map((c, j) => (j === i ? condition : c))
          : conditions.filter((_, j) => j !== i),
      ),
    );
  const at = (i: number, field: string) => `${id}-${i}-${field}`;
  return (
    <FieldSet className="gap-3 md:col-span-2">
      <FieldLegend variant="label">Applies when</FieldLegend>
      {conditions.map((c, i) => {
        const attribute = attributes.find((a) => a.slug === c.attribute);
        const type = attribute?.type ?? "text";
        const choices = choicesOf(attribute);
        const label = { hideLabel: i > 0, className: "md:flex-1" };
        return (
          <Fragment key={i}>
            {i > 0 && <p className="text-muted-foreground">and</p>}
            <fieldset
              aria-label={`Test ${i + 1}`}
              className="flex flex-col gap-2 max-md:rounded-md max-md:border max-md:p-2 md:flex-row md:items-end"
            >
              <Select
                id={at(i, "attribute")}
                label="Attribute"
                {...label}
                problem={c.attribute ? undefined : problem}
                value={c.attribute}
                onChange={(slug) => {
                  const next = attributes.find((a) => a.slug === slug);
                  const nextType = next?.type ?? "text";
                  set(i, {
                    attribute: slug,
                    op: numeric.has(nextType) ? c.op : "is",
                    value:
                      nextType === "checkbox"
                        ? true
                        : nextType === "select"
                          ? (optionsOf(next)[0]?.id ?? "")
                          : "",
                  });
                }}
              >
                {!c.attribute && (
                  <NativeSelectOption value="">Choose an attribute</NativeSelectOption>
                )}
                {attributes.map((a) => (
                  <NativeSelectOption key={a.id} value={a.slug}>
                    {a.name}
                  </NativeSelectOption>
                ))}
                {c.attribute && !attribute && (
                  <NativeSelectOption value={c.attribute}>{c.attribute}</NativeSelectOption>
                )}
              </Select>
              <Select
                id={at(i, "comparison")}
                label="Comparison"
                {...label}
                value={c.op}
                onChange={(op) => set(i, { ...c, op: op as Comparison })}
              >
                {comparisons
                  .filter(([op]) => op === "is" || op === c.op || numeric.has(type))
                  .map(([op, text]) => (
                    <NativeSelectOption key={op} value={op}>
                      {text}
                    </NativeSelectOption>
                  ))}
              </Select>
              {choices ? (
                <Select
                  id={at(i, "value")}
                  label="Value"
                  {...label}
                  value={String(c.value)}
                  onChange={(value) =>
                    set(i, { ...c, value: type === "checkbox" ? value === "true" : value })
                  }
                >
                  {c.value === "" && (
                    <NativeSelectOption value="">Choose a value</NativeSelectOption>
                  )}
                  {choices.map((o) => (
                    <NativeSelectOption key={o.id} value={o.id}>
                      {o.label}
                    </NativeSelectOption>
                  ))}
                </Select>
              ) : (
                <TextField
                  id={at(i, "value")}
                  label="Value"
                  hideLabel={i > 0}
                  problem={undefined}
                  value={String(c.value ?? "")}
                  onChange={(event) =>
                    set(i, {
                      ...c,
                      value: numeric.has(type) ? typed(event.target.value) : event.target.value,
                    })
                  }
                  {...(numeric.has(type) ? { type: "number" } : {})}
                />
              )}
              <Button
                variant="ghost"
                size="sm"
                touch
                aria-label={`Remove test ${i + 1}`}
                onClick={() => {
                  set(i, null);
                  const next = i < conditions.length - 1 ? i : i - 1;
                  editing.focusOn(next < 0 ? `${id}-add` : at(next, "attribute"));
                }}
                className="self-start md:self-auto"
              >
                Remove
              </Button>
            </fieldset>
          </Fragment>
        );
      })}
      <AddButton
        id={`${id}-add`}
        disabled={!attributes.length}
        onClick={() => {
          onChange(applicabilityOf([...conditions, { attribute: "", op: "is", value: "" }]));
          editing.focusOn(at(conditions.length, "attribute"));
        }}
      >
        Add test
      </AddButton>
      {conditions.every((c) => c.attribute) && <FieldProblem id={id} problem={problem} />}
    </FieldSet>
  );
}
