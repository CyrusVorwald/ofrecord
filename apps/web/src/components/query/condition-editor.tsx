import {
  isRelative,
  operatorsOf,
  operatorWords,
  type QueryCondition,
  type QueryOperator,
  valuelessOperators,
} from "@ofrecord/schemas/query";
import { conditionWords, filterRefusal } from "@ofrecord/schemas/query-check";
import { Button } from "@ofrecord/ui/components/button";
import { Checkbox } from "@ofrecord/ui/components/checkbox";
import { Field, FieldLabel, FieldLegend, FieldSet } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import {
  type FormEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import { inputOfInstant, instantOfInput } from "@/lib/format";
import type { ListField } from "@/lib/query-fields";
import { useQueryWhen } from "@/lib/query-when";
import { actorDirectory, records } from "@/lib/tables";

/** Marks a condition's first value control, where its editor puts focus (RL-9). */
const valueMark = { "data-condition-value": "" };

/** A condition form's first value control, by its mark (`valueMark`). */
const valueIn = (form: HTMLFormElement | null | undefined) =>
  form
    ? [...form.getElementsByTagName("*")].find(
        (el): el is HTMLElement =>
          el instanceof HTMLElement && el.dataset.conditionValue !== undefined,
      )
    : undefined;

/**
 * Where a condition's popover puts focus as it opens: the value of the editor it holds, so typing
 * goes there and Enter applies, as Linear's filter opens on its value (RL-9); the popover's first
 * control without one. The editor takes `form`, and the popover `initialFocus`, from one call, so
 * each popover finds its own editor, never another on the page (review N1).
 */
export function useValueFocus() {
  const form = useRef<HTMLFormElement>(null);
  return { form, initialFocus: () => valueIn(form.current) ?? true };
}

/** How many cases hold a value, where the list counted it (`count-case-values`). */
export type ValueCount = (value: string) => number | undefined;

/**
 * One condition of a filter (docs/client-architecture.md, Filters), as Linear's filter chip opens:
 * the field's name, its operators in words, closed by what it holds, and a value control of its
 * kind, each value with how many cases hold it where the list counted them. A value of the wrong
 * shape is refused before it is sent, in the server's own sentence, since both check with
 * `filterRefusal`.
 */
export function ConditionEditor({
  field,
  initial,
  onApply,
  onCancel,
  counts,
  formRef,
  autoFocus = false,
}: {
  field: ListField;
  initial?: QueryCondition | undefined;
  onApply: (condition: QueryCondition) => void;
  onCancel: () => void;
  counts?: ValueCount | undefined;
  /** The form, which its popover's `useValueFocus` finds the value in. */
  formRef?: RefObject<HTMLFormElement | null> | undefined;
  /** Mounted with no popover to place focus, it focuses its value itself. */
  autoFocus?: boolean;
}) {
  const ops = operatorsOf(field);
  // The operator and the value, held by TanStack Form as every form of more than one field is
  // (final review I15); the shape is checked on Apply, in the server's sentence.
  const editor = useForm({
    defaultValues: {
      op: initial?.op ?? (ops[0] as QueryOperator),
      value: (initial?.value ?? (field.kind === "yes_no" ? true : undefined)) as unknown,
    },
    onSubmit: ({ value: { op, value } }) => {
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
    },
  });
  const op = useStore(editor.store, (state) => state.values.op);
  const [problem, setProblem] = useState<string>();
  const id = useId();
  const own = useRef<HTMLFormElement>(null);
  const form = formRef ?? own;
  const focusOnMount = useEffectEvent(() => {
    if (autoFocus) valueIn(form.current)?.focus();
  });
  useEffect(() => focusOnMount(), []);
  const apply = (event: FormEvent) => {
    event.preventDefault();
    void editor.handleSubmit();
  };
  return (
    <form
      ref={form}
      onSubmit={apply}
      aria-label={`Filter by ${field.name}`}
      className="flex w-72 flex-col gap-3 p-1"
    >
      <p className="text-sm font-medium">{field.name}</p>
      <editor.Field name="op">
        {(bound) => (
          <OperatorSelect
            field={field}
            op={bound.state.value}
            onChange={(next) => {
              bound.handleChange(next);
              setProblem(undefined);
            }}
          />
        )}
      </editor.Field>
      {!valuelessOperators.includes(op) && (
        <editor.Field name="value">
          {(bound) => (
            <ValueInput
              id={id}
              field={field}
              op={op}
              value={bound.state.value}
              onChange={bound.handleChange}
              counts={counts}
            />
          )}
        </editor.Field>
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

/** A field's operators in words, closed by its kind; none where it takes only one. */
export function OperatorSelect({
  field,
  op,
  onChange,
}: {
  field: ListField;
  op: QueryOperator;
  onChange: (op: QueryOperator) => void;
}) {
  const ops = operatorsOf(field);
  if (ops.length < 2) return null;
  return (
    <NativeSelect
      aria-label="Operator"
      size="sm"
      value={op}
      onChange={(event) => onChange(event.target.value as QueryOperator)}
    >
      {ops.map((o) => (
        <NativeSelectOption key={o} value={o}>
          {operatorWords(o)}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

export interface ValueProps {
  id: string;
  field: ListField;
  op: QueryOperator;
  value: unknown;
  onChange: (value: unknown) => void;
  counts?: ValueCount | undefined;
}

/** The control a value of the field's kind takes. */
export function ValueInput(props: ValueProps) {
  const { field } = props;
  if (field.kind === "yes_no") return <YesNo {...props} />;
  if (field.kind === "choice") return <Choices {...props} options={field.options ?? []} />;
  // A person or a Record the list already knows by name: the Parties, say.
  if (field.options) return <Choices {...props} options={field.options} />;
  if (field.kind === "person") return <People {...props} />;
  if (field.kind === "reference") return <RecordsOf {...props} />;
  if (field.kind === "date" || field.kind === "instant") return <DateValue {...props} />;
  if (props.op === "between") return <Between {...props} />;
  return <One {...props} />;
}

/** Whether a value is relative to the list's day, or a span of them. */
const relativeValue = (value: unknown) =>
  isRelative(value) || (Array.isArray(value) && value.some(isRelative));

/**
 * A date or a time: one on the calendar, or one relative to the list's day, counted in the
 * Organization's zone, as Linear's date filters offer both; the days a relative one names are
 * said under it.
 */
function DateValue(props: ValueProps) {
  const [relative, setRelative] = useState(relativeValue(props.value));
  const when = useQueryWhen();
  const said =
    relative && props.value !== undefined
      ? conditionWords(
          { field: props.field.key, op: props.op, value: props.value as QueryCondition["value"] },
          props.field,
          undefined,
          when,
        ).value
      : null;
  return (
    <div className="flex flex-col gap-2">
      <NativeSelect
        aria-label="Date"
        size="sm"
        value={relative ? "relative" : "calendar"}
        onChange={(event) => {
          setRelative(event.target.value === "relative");
          props.onChange(undefined);
        }}
      >
        <NativeSelectOption value="calendar">On the calendar</NativeSelectOption>
        <NativeSelectOption value="relative">Relative to today</NativeSelectOption>
      </NativeSelect>
      {!relative && (props.op === "between" ? <Between {...props} /> : <One {...props} />)}
      {relative && <Relative {...props} />}
      {said && <p className="text-xs text-muted-foreground">{said}</p>}
    </div>
  );
}

const units = [
  ["D", "days"],
  ["W", "weeks"],
  ["M", "months"],
] as const;
/** A relative value's parts: how many, of what, and which way; today when none is set. */
const partsOfRelative = (value: unknown) => {
  const match = typeof value === "string" ? /^([-+]?)P(\d+)([DWM])$/.exec(value) : null;
  return {
    count: match ? Number(match[2]) : 0,
    unit: (match?.[3] ?? "D") as "D" | "W" | "M",
    ago: match ? match[1] === "-" : true,
  };
};

/**
 * A relative date: "30 days ago" or "in 1 week" for one end, "the last 4 weeks" for a span ending
 * today.
 */
function Relative({ op, value, onChange }: ValueProps) {
  const span = op === "between";
  const held = partsOfRelative(span && Array.isArray(value) ? value[0] : value);
  const [parts, setParts] = useState(held);
  const send = (next: typeof parts) => {
    setParts(next);
    const one = `${next.ago && next.count > 0 ? "-" : ""}P${next.count}${next.unit}`;
    onChange(span ? [`-P${next.count}${next.unit}`, "P0D"] : one);
  };
  return (
    <div className="flex items-center gap-2 text-sm">
      {span && <span className="text-muted-foreground">Last</span>}
      <Input
        {...valueMark}
        aria-label="How many"
        type="number"
        min={span ? 1 : 0}
        max={9999}
        value={parts.count}
        onChange={(event) => send({ ...parts, count: Math.max(0, Number(event.target.value)) })}
        className="h-11 w-20 md:h-8"
      />
      <NativeSelect
        aria-label="Unit"
        size="sm"
        value={parts.unit}
        onChange={(event) => send({ ...parts, unit: event.target.value as "D" | "W" | "M" })}
      >
        {units.map(([u, words]) => (
          <NativeSelectOption key={u} value={u}>
            {words}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {!span && (
        <NativeSelect
          aria-label="Which way"
          size="sm"
          value={parts.ago ? "ago" : "ahead"}
          onChange={(event) => send({ ...parts, ago: event.target.value === "ago" })}
        >
          <NativeSelectOption value="ago">ago</NativeSelectOption>
          <NativeSelectOption value="ahead">from today</NativeSelectOption>
        </NativeSelect>
      )}
    </div>
  );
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
  if (kind === "instant" && typeof value === "string") return inputOfInstant(value);
  return String(value);
};
const read = (kind: ListField["kind"], typed: string): unknown => {
  if (typed === "") return undefined;
  if (kind === "number") return Number(typed);
  if (kind === "instant") return instantOfInput(typed)?.toISOString();
  return typed;
};

function One({ id, field, value, onChange }: ValueProps) {
  return (
    <Input
      id={id}
      {...valueMark}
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
          {...(i === 0 ? valueMark : {})}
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
      {...valueMark}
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

/** A list of values to tick, each by its label, with how many cases hold it where counted. */
function Choices({
  id,
  value,
  onChange,
  options,
  counts,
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
      {options.map((o, i) => (
        <Field key={o.id} orientation="horizontal" className="min-h-11 items-center md:min-h-7">
          <Checkbox
            {...(i === 0 ? valueMark : {})}
            id={`${id}-${o.id}`}
            aria-description={countWords(counts?.(o.id))}
            checked={chosen.has(o.id)}
            onCheckedChange={(on) => toggle(o.id, on === true)}
          />
          <FieldLabel htmlFor={`${id}-${o.id}`} className="min-w-0 flex-1 font-normal">
            <span className="truncate">{o.label}</span>
            <Counted n={counts?.(o.id)} />
          </FieldLabel>
        </Field>
      ))}
    </FieldSet>
  );
}

/** How many cases hold a value, beside it, as Linear's filter menu counts them. */
export function Counted({
  n,
  noun = ["case", "cases"],
}: {
  n: number | undefined;
  noun?: [string, string];
}) {
  if (n === undefined) return null;
  // Said as the value's description (`countWords`), so its name stays its label as counts arrive.
  return (
    <span aria-hidden className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground tabular-nums">
      {countWords(n, noun)}
    </span>
  );
}

/** A count as a value's description: "3 cases". */
export const countWords = (n: number | undefined, noun: [string, string] = ["case", "cases"]) =>
  n === undefined ? undefined : `${n} ${n === 1 ? noun[0] : noun[1]}`;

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
