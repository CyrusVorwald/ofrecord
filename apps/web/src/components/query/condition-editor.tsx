import {
  isRelative,
  operatorsOf,
  operatorWords,
  type QueryCondition,
  type QueryOperator,
  valuelessOperators,
} from "@ofrecord/schemas/query";
import { filterRefusal } from "@ofrecord/schemas/query-check";
import { Button } from "@ofrecord/ui/components/button";
import { Checkbox } from "@ofrecord/ui/components/checkbox";
import { Field, FieldLabel, FieldLegend, FieldSet } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import type { ListField } from "@/lib/query-fields";
import { actorDirectory, records } from "@/lib/tables";

/**
 * One condition of a filter (docs/client-architecture.md, Filters), as Linear's filter chip opens:
 * the field's name, its operators in words, closed by what it holds, and a value control of its
 * kind. A value of the wrong shape is refused before it is sent, in the server's own sentence,
 * since both check with `filterRefusal`.
 */
export function ConditionEditor({
  field,
  initial,
  onApply,
  onCancel,
}: {
  field: ListField;
  initial?: QueryCondition | undefined;
  onApply: (condition: QueryCondition) => void;
  onCancel: () => void;
}) {
  const ops = operatorsOf(field);
  const [op, setOp] = useState<QueryOperator>(initial?.op ?? (ops[0] as QueryOperator));
  const [value, setValue] = useState<unknown>(
    initial?.value ?? (field.kind === "yes_no" ? true : undefined),
  );
  const [problem, setProblem] = useState<string>();
  const id = useId();
  const apply = (event: FormEvent) => {
    event.preventDefault();
    const condition: QueryCondition = {
      field: field.key,
      op,
      ...(valuelessOperators.includes(op) ? {} : { value: value as QueryCondition["value"] }),
    };
    const refusal = filterRefusal(condition, {
      subject: "cases",
      fieldOf: () => field,
      asOf: false,
    });
    if (refusal) setProblem(refusal.message);
    else onApply(condition);
  };
  return (
    <form
      onSubmit={apply}
      aria-label={`Filter by ${field.name}`}
      className="flex w-72 flex-col gap-3 p-1"
    >
      <p className="text-sm font-medium">{field.name}</p>
      {ops.length > 1 && (
        <NativeSelect
          aria-label="Operator"
          size="sm"
          value={op}
          onChange={(event) => {
            setOp(event.target.value as QueryOperator);
            setProblem(undefined);
          }}
        >
          {ops.map((o) => (
            <NativeSelectOption key={o} value={o}>
              {operatorWords(o, field.many)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      )}
      {!valuelessOperators.includes(op) && (
        <ValueInput id={id} field={field} op={op} value={value} onChange={setValue} />
      )}
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} touch>
          Cancel
        </Button>
        <Button type="submit" size="sm" touch>
          Apply
        </Button>
      </div>
    </form>
  );
}

interface ValueProps {
  id: string;
  field: ListField;
  op: QueryOperator;
  value: unknown;
  onChange: (value: unknown) => void;
}

/** The control a value of the field's kind takes. */
function ValueInput(props: ValueProps) {
  const { field } = props;
  if (field.kind === "yes_no") return <YesNo {...props} />;
  if (field.kind === "choice") return <Choices {...props} options={field.options ?? []} />;
  if (field.kind === "person") return <People {...props} />;
  if (field.kind === "reference") return <RecordsOf {...props} />;
  if (props.op === "between") return <Between {...props} />;
  return <One {...props} />;
}

const inputType = (kind: ListField["kind"]) =>
  kind === "number"
    ? "number"
    : kind === "date"
      ? "date"
      : kind === "instant"
        ? "datetime-local"
        : "text";

/** A text, number, date, or time value as its input holds it, and back. */
const shown = (kind: ListField["kind"], value: unknown) => {
  if (value === undefined || isRelative(value)) return "";
  if (kind === "instant" && typeof value === "string") {
    const at = new Date(value);
    return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  }
  return String(value);
};
const read = (kind: ListField["kind"], typed: string): unknown => {
  if (typed === "") return undefined;
  if (kind === "number") return Number(typed);
  if (kind === "instant") return new Date(typed).toISOString();
  return typed;
};

function One({ id, field, value, onChange }: ValueProps) {
  return (
    <Input
      id={id}
      aria-label="Value"
      type={inputType(field.kind)}
      step={field.kind === "number" ? "any" : undefined}
      value={shown(field.kind, value)}
      onChange={(event) => onChange(read(field.kind, event.target.value))}
      className="h-11 md:h-8"
    />
  );
}

function Between({ field, value, onChange }: ValueProps) {
  const pair = Array.isArray(value) ? value : [undefined, undefined];
  const set = (i: 0 | 1, typed: string) => {
    const next = [...pair];
    next[i] = read(field.kind, typed);
    onChange(next);
  };
  return (
    <div className="flex items-center gap-2 text-sm">
      {([0, 1] as const).map((i) => (
        <Input
          key={i}
          aria-label={i === 0 ? "From" : "To"}
          type={inputType(field.kind)}
          step={field.kind === "number" ? "any" : undefined}
          value={shown(field.kind, pair[i])}
          onChange={(event) => set(i, event.target.value)}
          className="h-11 md:h-8"
        />
      ))}
    </div>
  );
}

function YesNo({ value, onChange }: ValueProps) {
  return (
    <NativeSelect
      aria-label="Value"
      size="sm"
      value={value === false ? "no" : "yes"}
      onChange={(event) => onChange(event.target.value === "yes")}
    >
      <NativeSelectOption value="yes">Yes</NativeSelectOption>
      <NativeSelectOption value="no">No</NativeSelectOption>
    </NativeSelect>
  );
}

/** A list of values to tick, each by its label. */
function Choices({
  id,
  value,
  onChange,
  options,
}: ValueProps & { options: { id: string; label: string }[] }) {
  const chosen = new Set(Array.isArray(value) ? (value as string[]) : []);
  const toggle = (id: string, on: boolean) => {
    const next = new Set(chosen);
    if (on) next.add(id);
    else next.delete(id);
    onChange([...next]);
  };
  return (
    <FieldSet className="max-h-56 gap-1 overflow-y-auto">
      <FieldLegend className="sr-only">Values</FieldLegend>
      {options.map((o) => (
        <Field key={o.id} orientation="horizontal" className="min-h-11 items-center md:min-h-7">
          <Checkbox
            id={`${id}-${o.id}`}
            checked={chosen.has(o.id)}
            onCheckedChange={(on) => toggle(o.id, on === true)}
          />
          <FieldLabel htmlFor={`${id}-${o.id}`} className="truncate font-normal">
            {o.label}
          </FieldLabel>
        </Field>
      ))}
    </FieldSet>
  );
}

function People(props: ValueProps) {
  const actors = useQuery(actorDirectory).data?.items ?? [];
  const options = [
    { id: "me", label: "Me" },
    ...actors
      .filter((a) => a.kind === "member" && !a.disabled_at)
      .map((a) => ({ id: a.id, label: a.display_name })),
  ];
  return <Choices {...props} options={options} />;
}

/** The Records of the Object a reference names, by name, the first 200. */
function RecordsOf(props: ValueProps) {
  const objectId = props.field.attribute?.config.object_id;
  const found = useQuery({
    ...records.listOptions({ object_id: typeof objectId === "string" ? objectId : "", limit: 200 }),
    enabled: typeof objectId === "string",
  }).data?.items;
  const options = (found ?? []).map((r) => ({ id: r.id, label: r.title ?? "Record" }));
  return <Choices {...props} options={options} />;
}
