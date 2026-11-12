import {
  isRelative,
  operatorsOf,
  operatorWords,
  parseRelative,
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
import { folded } from "@/lib/folded";
import { counted, inputOfInstant, instantOfInput } from "@/lib/format";
import type { ListField } from "@/lib/query-fields";
import { useQueryWhen } from "@/lib/query-when";
import { useRecordSearch } from "@/lib/record-search";
import { actorDirectory, recordName } from "@/lib/tables";
import { useValueNames } from "@/lib/value-names";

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
 * One condition of a filter (docs/client/lists.md, The case list, Views, and My work, the filter bar), as Linear's filter chip opens:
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
  noun,
  formRef,
  autoFocus = false,
}: {
  field: ListField;
  initial?: QueryCondition | undefined;
  onApply: (condition: QueryCondition) => void;
  onCancel: () => void;
  counts?: ValueCount | undefined;
  /** What `counts` counts; cases unless said. */
  noun?: [string, string] | undefined;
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
    // The editor's own refusal is the one shown, never the browser's bubble (quality web-16).
    <form
      ref={form}
      noValidate
      onSubmit={apply}
      aria-label={`Filter by ${field.name}`}
      className="flex w-72 flex-col gap-3 p-1 max-md:w-full"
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
              noun={noun}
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
  noun?: [string, string] | undefined;
}

/** The control a value of the field's kind takes. */
export function ValueInput(props: ValueProps) {
  const { field } = props;
  if (field.kind === "yes_no") return <YesNo {...props} />;
  if (field.kind === "choice") return <Choices {...props} options={field.options ?? []} />;
  // A person or a value the list already knows by name.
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
/**
 * A relative value's parts, read by the query's own grammar (`parseRelative`): how many as typed,
 * of what, and which way; empty when none is set or the value is not one.
 */
const partsOfRelative = (value: unknown) => {
  const parsed = parseRelative(value);
  return {
    typed: parsed ? String(parsed.count) : "",
    unit: parsed?.unit ?? "D",
    ago: parsed ? parsed.sign === "-" : true,
  };
};

/**
 * How many, as typed: a whole number from `least` to 9,999, or none. Emptied is no count, never 0,
 * as NumberField reads it; so is a negative, a decimal or one out of range (quality web-16).
 */
const countOf = (typed: string, least: number) => {
  const n = Number(typed);
  return typed !== "" && Number.isInteger(n) && n >= least && n <= 9999 ? n : undefined;
};

/**
 * A relative date: "30 days ago" or "in 1 week" for one end, "the last 4 weeks" for a span ending
 * today.
 */
function Relative({ op, value, onChange }: ValueProps) {
  const span = op === "between";
  const held = partsOfRelative(span && Array.isArray(value) ? value[0] : value);
  const [parts, setParts] = useState(held);
  // No count is no value, so Apply refuses it in the editor's own sentence.
  const send = (next: typeof parts) => {
    setParts(next);
    const { typed, unit, ago } = next;
    const count = countOf(typed, span ? 1 : 0);
    if (count === undefined) return onChange(undefined);
    onChange(
      span ? [`-P${count}${unit}`, "P0D"] : `${ago && count > 0 ? "-" : ""}P${count}${unit}`,
    );
  };
  return (
    <div className="flex items-center gap-2 text-sm">
      {span && <span className="text-muted-foreground">Last</span>}
      <Input
        {...valueMark}
        aria-label="How many"
        type="number"
        inputMode="numeric"
        step={1}
        min={span ? 1 : 0}
        max={9999}
        // What was typed, so a value that is no count stays in the field as Apply refuses it.
        value={parts.typed}
        onChange={(event) => send({ ...parts, typed: event.target.value })}
        className="h-8 w-20 pointer-coarse:h-11"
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
      className="h-8 pointer-coarse:h-11"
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
          className="h-8 pointer-coarse:h-11"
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

/** A list past this many values gets a box to find one (I-01). */
const LONG_LIST = 10;

type Row = { id: string; label: string };

const valuesOf = (value: unknown) => (Array.isArray(value) ? (value as string[]) : []);

/** Tick or untick one of the values held. */
const withValue = (value: unknown, id: string, on: boolean) => {
  const next = new Set(valuesOf(value));
  if (on) next.add(id);
  else next.delete(id);
  return [...next];
};

/**
 * The values to show first: those chosen when the list opened or the search last changed, never on
 * a tick, or rows would move under the pointer (ST-1).
 */
function usePinned(value: unknown, search: string) {
  const [pinned, setPinned] = useState({ search, ids: valuesOf(value) });
  if (pinned.search !== search) setPinned({ search, ids: valuesOf(value) });
  return pinned.ids;
}

/** The rows with `pinned` first, in the order chosen; those not listed come from `named`. */
const pinnedFirst = (rows: Row[], pinned: string[], named: (id: string) => string): Row[] => [
  ...pinned.map((id) => rows.find((r) => r.id === id) ?? { id, label: named(id) }),
  ...rows.filter((r) => !pinned.includes(r.id)),
];

/** With a search typed: what it found, Enter's first, then the values held that it did not find. */
const foundThenPinned = (found: Row[], pinned: string[], named: (id: string) => string): Row[] => [
  ...found,
  ...pinned.filter((id) => !found.some((r) => r.id === id)).map((id) => ({ id, label: named(id) })),
];

/**
 * A long list's box, its condition's first focus. Enter with words typed ticks the first value
 * found (`onEnter`); with none, or with Cmd or Ctrl, it applies.
 */
function ValueSearch({
  typed,
  onTyped,
  onEnter,
}: {
  typed: string;
  onTyped: (typed: string) => void;
  onEnter: () => void;
}) {
  return (
    <Input
      {...valueMark}
      type="search"
      aria-label="Find a value"
      placeholder="Find a value"
      value={typed}
      onChange={(event) => onTyped(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        if (event.metaKey || event.ctrlKey || !typed.trim())
          event.currentTarget.form?.requestSubmit();
        else onEnter();
      }}
      className="h-8 pointer-coarse:h-11"
    />
  );
}

/** Each value to tick by its label, with how many cases hold it where counted. */
function ValueRows({
  id,
  rows,
  value,
  onChange,
  counts,
  noun,
  searched,
}: Pick<ValueProps, "id" | "value" | "onChange" | "counts" | "noun"> & {
  rows: Row[];
  /** The list has a box: it takes first focus, and the list holds its height as results change. */
  searched: boolean;
}) {
  const chosen = new Set(valuesOf(value));
  return (
    <FieldSet className={`${searched ? "h-56" : "max-h-56"} min-w-0 gap-1 overflow-y-auto`}>
      <FieldLegend className="sr-only">Values</FieldLegend>
      {rows.map((o, i) => (
        <Field
          key={o.id}
          orientation="horizontal"
          className="min-h-7 min-w-0 items-center pointer-coarse:min-h-11"
        >
          <Checkbox
            {...(i === 0 && !searched ? valueMark : {})}
            id={`${id}-${o.id}`}
            aria-description={countWords(counts?.(o.id), noun)}
            checked={chosen.has(o.id)}
            onCheckedChange={(on) => onChange(withValue(value, o.id, on === true))}
          />
          <FieldLabel htmlFor={`${id}-${o.id}`} className="min-w-0 flex-1 font-normal">
            <span className="line-clamp-2 min-w-0 break-words">{o.label}</span>
            <Counted n={counts?.(o.id)} noun={noun} />
          </FieldLabel>
        </Field>
      ))}
    </FieldSet>
  );
}

/** What a searched list says under its rows, one line kept whatever it says, so Apply holds still. */
const Saying = ({ words }: { words: string | undefined }) => (
  <p role="status" className="min-h-4 text-xs text-muted-foreground">
    {words}
  </p>
);

/** A closed list of values to tick; past `LONG_LIST`, with a box that finds one on the client. */
function Choices({ options, ...props }: ValueProps & { options: Row[] }) {
  const [typed, setTyped] = useState("");
  const pinned = usePinned(props.value, folded(typed));
  if (options.length <= LONG_LIST) return <ValueRows {...props} rows={options} searched={false} />;
  const search = folded(typed);
  const found = options.filter((o) => folded(o.label).includes(search));
  const nameOf = (id: string) => options.find((o) => o.id === id)?.label ?? "";
  const rows = search
    ? foundThenPinned(found, pinned, nameOf)
    : pinnedFirst(options, pinned, nameOf);
  return (
    <div className="flex flex-col gap-1">
      <ValueSearch
        typed={typed}
        onTyped={setTyped}
        onEnter={() => {
          const first = found[0];
          if (first)
            props.onChange(
              withValue(props.value, first.id, !valuesOf(props.value).includes(first.id)),
            );
        }}
      />
      <ValueRows {...props} rows={rows} searched />
      <Saying words={found.length === 0 ? "No value matches." : undefined} />
    </div>
  );
}

/** How many cases hold a value, beside it, as Linear's filter menu counts them. */
export function Counted({
  n,
  noun = ["case", "cases"],
}: {
  n: number | undefined;
  noun?: [string, string] | undefined;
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
  n === undefined ? undefined : counted(n, noun[0], noun[1]);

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

/** The Object a reference's values are records of. */
const objectOf = (field: ListField) => {
  const named = field.recordObjectId ?? field.attribute?.config.object_id;
  return typeof named === "string" ? named : undefined;
};

/**
 * The records of the Object a reference names, read a page at a time and found by name on the
 * server (`useRecordSearch`), the values chosen first by their own read while nothing is typed, so
 * a value past the page stays ticked by its name.
 */
function RecordsOf(props: ValueProps) {
  const { field, value, onChange } = props;
  const [typed, setTyped] = useState("");
  const search = useRecordSearch(objectOf(field), typed, true);
  const pinned = usePinned(value, search.q);
  const nameOf = useValueNames([{ field: field.key, op: "any_of", value: pinned }], () => field);
  const read = search.records.map((r) => ({ id: r.id, label: recordName(r, "Record").name }));
  const named = (id: string) => nameOf(field, id);
  const rows =
    search.q === "" ? pinnedFirst(read, pinned, named) : foundThenPinned(read, pinned, named);
  // Enter pressed before the search rests lands on what the search finds, not on the last list.
  const enterWaits = useRef(false);
  const tickFirst = useEffectEvent(() => {
    const first = read[0];
    if (first) onChange(withValue(value, first.id, !valuesOf(value).includes(first.id)));
  });
  const settled = !search.waiting;
  useEffect(() => {
    if (!settled || !enterWaits.current) return;
    enterWaits.current = false;
    tickFirst();
  }, [settled]);
  return (
    <div className="flex flex-col gap-1">
      <ValueSearch
        typed={typed}
        onTyped={(next) => {
          enterWaits.current = false;
          setTyped(next);
        }}
        onEnter={() => {
          if (search.waiting) enterWaits.current = !search.paused;
          else tickFirst();
        }}
      />
      <ValueRows {...props} rows={rows} searched />
      <Saying
        words={
          objectOf(field) === undefined
            ? "Loading records"
            : search.error
              ? "Could not search"
              : search.saying(read.length, false)
        }
      />
    </div>
  );
}
