import { addressPartNames, addressParts } from "@ofrecord/schemas/lists";
import { formatNumber } from "@ofrecord/schemas/number-format";
import { Button } from "@ofrecord/ui/components/button";
import { Checkbox } from "@ofrecord/ui/components/checkbox";
import {
  Field,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@ofrecord/ui/components/input-group";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { Textarea } from "@ofrecord/ui/components/textarea";
import { Tip } from "@ofrecord/ui/components/tip";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { AddButton } from "@/components/add-button";
import { FieldProblem } from "@/components/field-problem";
import { selectOptions } from "@/components/fields";
import { RecordChoice } from "@/components/record-choice";
import { inputOfInstant } from "@/lib/format";
import type { ValueField } from "@/lib/intake";
import { actorDirectory } from "@/lib/tables";

/** The reader's time zone, which a date and time field is filled in. */
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll("_", " ");

/** A field opened where its value stands: tighter, its label for a screen reader alone. */
const IN_PLACE = { field: "gap-1", label: "sr-only", legend: "sr-only" };
const AS_FORM = { field: undefined, label: undefined, legend: "flex gap-2" };

export function ValueControl({
  field,
  id,
  problem,
  value,
  notes = [],
  busy = false,
  inPlace = false,
}: {
  field: ValueField;
  id: string;
  problem?: string | undefined;
  value?: unknown;
  /**
   * Opened where the value stands, under its own label (records-lists RL-16): the field's label is
   * for a screen reader alone, and Add another sits beside the last control, so the field keeps
   * the value's size.
   */
  inPlace?: boolean;
  /** Said under the field and describing it, never announced: a Check's concerns (A). */
  notes?: string[];
  /** A spinner where the note lands, while what the field is checked by is read. */
  busy?: boolean;
}) {
  const described = describedBy(field, id, problem, notes.length > 0);
  const control: ControlProps = {
    id,
    name: field.slug,
    "aria-invalid": problem ? true : undefined,
    "aria-required": field.required || undefined,
    "aria-describedby": described,
  };
  const label = (
    <>
      {field.label}{" "}
      {!field.required && field.type !== "checkbox" && (
        <span className="font-normal text-muted-foreground">(optional)</span>
      )}{" "}
      {field.type === "timestamp" && (
        <span className="font-normal text-muted-foreground">{zone}</span>
      )}
    </>
  );
  const description = field.description && (
    <FieldDescription id={`${id}-description`}>{field.description}</FieldDescription>
  );
  const error = (
    <>
      <FieldNote id={id} notes={notes} busy={busy} />
      <FieldProblem id={id} problem={problem} />
    </>
  );
  const invalid = problem ? true : undefined;
  const placed = inPlace ? IN_PLACE : AS_FORM;

  if (field.type === "checkbox") {
    return (
      <Field orientation="horizontal" data-invalid={invalid}>
        <Checkbox
          {...control}
          value="true"
          uncheckedValue="false"
          defaultChecked={value === true}
        />
        <div className="flex flex-col gap-1">
          <FieldLabel htmlFor={id} className="pointer-coarse:min-h-11 pointer-coarse:items-center">
            {label}
          </FieldLabel>
          {description}
          {error}
        </div>
      </Field>
    );
  }
  if (field.type === "multi_select" || field.type === "location") {
    return (
      <FieldSet aria-describedby={described} data-invalid={invalid}>
        <FieldLegend variant="label" className={placed.legend}>
          {label}
        </FieldLegend>
        {description}
        {field.type === "location" ? (
          <Address control={control} value={value} />
        ) : (
          <Choices field={field} control={control} value={value} />
        )}
        {error}
      </FieldSet>
    );
  }
  return (
    <Field data-invalid={invalid} className={placed.field}>
      <FieldLabel htmlFor={id} className={placed.label}>
        {label}
      </FieldLabel>
      {description}
      {field.multiple ? (
        <Several
          field={field}
          control={control}
          values={Array.isArray(value) ? value : []}
          inPlace={inPlace}
        />
      ) : (
        <Control field={field} control={control} value={value} />
      )}
      {error}
    </Field>
  );
}

/** What a field's Checks say under it, where a spinner stands while they are read (A). */
const FieldNote = ({ id, notes, busy }: { id: string; notes: string[]; busy: boolean }) => (
  <>
    {busy && <Spinner aria-hidden className="size-3.5 text-muted-foreground" />}
    {notes.length > 0 && (
      <div id={`${id}-note`} className="flex flex-col gap-1 text-sm text-pretty">
        {notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
      </div>
    )}
  </>
);

/** What describes a field's control: its description, a currency's code, its note, and its problem. */
const describedBy = (field: ValueField, id: string, problem: string | undefined, noted: boolean) =>
  [
    field.description && `${id}-description`,
    field.currency && `${id}-currency`,
    noted && `${id}-note`,
    problem && `${id}-error`,
  ]
    .filter(Boolean)
    .join(" ") || undefined;

type ControlProps = {
  id: string;
  name: string;
  "aria-invalid": boolean | undefined;
  "aria-required": boolean | undefined;
  "aria-describedby": string | undefined;
  /** Each value after a field's first, which its label names, is named by its place. */
  "aria-label"?: string;
};

/** One control per value held, at least one, and Add another, which puts focus in the new one. */
function Several({
  field,
  control,
  values,
  inPlace = false,
}: {
  field: ValueField;
  control: ControlProps;
  values: unknown[];
  inPlace?: boolean;
}) {
  const [count, setCount] = useState(Math.max(values.length, 1));
  const add = () => setCount((n) => n + 1);
  const controls = Array.from({ length: count }, (_, i) => (
    <Control
      // biome-ignore lint/suspicious/noArrayIndexKey: controls are only added, so each one's place names it while the form shows
      key={i}
      field={field}
      control={
        i === 0
          ? control
          : { ...control, id: `${control.id}-${i}`, "aria-label": `${field.label} ${i + 1}` }
      }
      value={values[i]}
      autoFocus={i >= Math.max(values.length, 1)}
    />
  ));
  // In place, Add another is an icon beside the last control, so the field adds no line (RL-16).
  if (inPlace)
    return (
      <div className="flex flex-col gap-2">
        {controls.map((c, i) => (
          <div key={c.key} className="flex items-center gap-1 *:first:min-w-0 *:first:flex-1">
            {c}
            {i === count - 1 && (
              <Tip label="Add another">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  touch
                  aria-label="Add another"
                  onClick={add}
                >
                  <PlusIcon aria-hidden />
                </Button>
              </Tip>
            )}
          </div>
        ))}
      </div>
    );
  return (
    <div className="flex flex-col gap-2">
      {controls}
      <AddButton onClick={add}>Add another</AddButton>
    </div>
  );
}

/** A Choices field's options, each a checkbox, those held checked. */
function Choices({
  field,
  control,
  value,
}: {
  field: ValueField;
  control: ControlProps;
  value: unknown;
}) {
  const held = new Set((Array.isArray(value) ? value : []).map((v) => v?.option_id));
  return field.options?.map((option, index) => {
    const id = index === 0 ? control.id : `${control.id}-${option.id}`;
    return (
      <Field key={option.id} orientation="horizontal">
        <Checkbox
          id={id}
          name={control.name}
          value={option.id}
          defaultChecked={held.has(option.id)}
          aria-invalid={control["aria-invalid"]}
        />
        <FieldLabel
          htmlFor={id}
          className="font-normal pointer-coarse:min-h-11 pointer-coarse:items-center"
        >
          {option.label}
        </FieldLabel>
      </Field>
    );
  });
}

/**
 * An address: its first line alone until that line takes focus or the field holds more, then
 * every part, each labelled, so a form shows one line for it where Attio shows one (OR-9).
 */
function Address({ control, value }: { control: ControlProps; value: unknown }) {
  const held: Partial<Record<string, unknown>> =
    typeof value === "object" && value !== null ? value : {};
  const [open, setOpen] = useState(() =>
    addressParts.some((part, index) => index > 0 && String(held[part] ?? "") !== ""),
  );
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {addressParts.map((part, index) => {
        const id = index === 0 ? control.id : `${control.id}-${part}`;
        return (
          <Field
            key={part}
            hidden={index > 0 && !open}
            className={index < 2 ? "md:col-span-2" : undefined}
          >
            <FieldLabel htmlFor={id} className="font-normal">
              {addressPartNames[part]}
            </FieldLabel>
            <Input
              id={id}
              name={`${control.name}.${part}`}
              defaultValue={String(held[part] ?? "")}
              aria-invalid={control["aria-invalid"]}
              data-touch
              {...(index === 0 ? { onFocus: () => setOpen(true) } : {})}
            />
          </Field>
        );
      })}
    </div>
  );
}

/** What a control holds of a value as stored, for the reader to change. */
function heldText(type: string, value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value !== "object") {
    // In the zone times are shown in, not the device's (review R2-S5).
    if (type === "timestamp") return inputOfInstant(String(value));
    return String(value);
  }
  const held: Partial<Record<string, unknown>> = value;
  // An amount is drawn grouped, as the offer it came from says it (review S3), and exact, never at
  // its attribute's decimal places, so saving it unchanged keeps it.
  if (type === "currency" && typeof held.amount === "string") return formatNumber(held.amount);
  return String(
    held.amount ?? held.option_id ?? held.record_id ?? held.actor_id ?? held.e164 ?? "",
  );
}

/** A value's control by its type (docs/client/starting-a-case.md, starting a case). */
function Control({
  field,
  control: given,
  value,
  autoFocus,
}: {
  field: ValueField;
  control: ControlProps;
  value: unknown;
  autoFocus?: boolean;
}): ReactNode {
  const control = { ...given, defaultValue: heldText(field.type, value), autoFocus };
  switch (field.type) {
    case "text":
      return field.long ? <Textarea {...control} rows={2} /> : <Input {...control} data-touch />;
    case "email":
      return <Input {...control} type="email" autoComplete="email" data-touch />;
    case "phone":
      return <Input {...control} type="tel" autoComplete="tel" data-touch />;
    case "number":
      return <Input {...control} inputMode="decimal" data-touch />;
    case "rating":
      return (
        <Input
          {...control}
          type="number"
          inputMode="numeric"
          min={0}
          max={field.max ?? 5}
          data-touch
          className="md:max-w-32"
        />
      );
    case "currency":
      return (
        <InputGroup className="pointer-coarse:h-11 md:max-w-64">
          <InputGroupInput {...control} inputMode="decimal" data-touch />
          <InputGroupAddon align="inline-end">
            <InputGroupText id={`${given.id}-currency`}>{field.currency}</InputGroupText>
          </InputGroupAddon>
        </InputGroup>
      );
    case "date":
      return <Input {...control} type="date" data-touch className="md:max-w-64" />;
    case "timestamp":
      return <Input {...control} type="datetime-local" data-touch className="md:max-w-64" />;
    case "select":
      return <Choose control={control} required={field.required} options={field.options} />;
    case "record_reference":
      return <RecordChoice field={field} control={control} />;
    case "actor_reference":
      return <PersonChoice field={field} control={control} />;
    default:
      return null;
  }
}

type Choosing = ControlProps & { defaultValue: string; autoFocus: boolean | undefined };

/** A native select of `options`, first "None", or "Choose one" when a value is required. */
function Choose({
  control,
  required,
  options,
}: {
  control: Choosing;
  required?: boolean | undefined;
  options: { id: string; label: string }[] | undefined;
}) {
  return (
    <NativeSelect {...control} data-touch>
      <NativeSelectOption value="">{required ? "Choose one" : "None"}</NativeSelectOption>
      {selectOptions((options ?? []).map((o) => [o.id, o.label]))}
    </NativeSelect>
  );
}

/** A member of the directory, which the shell reads whole, as a native select. */
function PersonChoice({ field, control }: { field: ValueField; control: Choosing }) {
  const options = useQuery(actorDirectory)
    .data?.items.filter((p) => p.kind === "member")
    .map((p) => ({ id: p.id, label: p.display_name }));
  // Drawn again once read, so the value held is chosen.
  return (
    <Choose
      key={options ? "read" : "reading"}
      control={control}
      required={field.required}
      options={options}
    />
  );
}
