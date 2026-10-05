import { addressParts } from "@ofrecord/schemas/lists";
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
import { Textarea } from "@ofrecord/ui/components/textarea";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { FieldProblem } from "@/components/field-problem";
import type { ValueField } from "@/lib/intake";
import { actorDirectory, recordName, records } from "@/lib/tables";

const addressLabels: Record<(typeof addressParts)[number], string> = {
  line1: "Address line 1",
  line2: "Address line 2",
  city: "City",
  region: "State or region",
  postal_code: "Postal code",
  country: "Country",
};

/** The reader's time zone, which a date and time field is filled in. */
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll("_", " ");

export function ValueControl({
  field,
  id,
  problem,
  value,
}: {
  field: ValueField;
  id: string;
  problem: string | undefined;
  value?: unknown;
}) {
  const described = describedBy(field, id, problem);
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
  const error = <FieldProblem id={id} problem={problem} />;
  const invalid = problem ? true : undefined;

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
          <FieldLabel htmlFor={id} className="max-md:min-h-11 max-md:items-center">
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
        <FieldLegend variant="label" className="flex gap-2">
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
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {description}
      {field.multiple ? (
        <Several field={field} control={control} values={Array.isArray(value) ? value : []} />
      ) : (
        <Control field={field} control={control} value={value} />
      )}
      {error}
    </Field>
  );
}

/** What describes a field's control: its description, a currency's code, and its problem. */
const describedBy = (field: ValueField, id: string, problem: string | undefined) =>
  [
    field.description && `${id}-description`,
    field.currency && `${id}-currency`,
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
}: {
  field: ValueField;
  control: ControlProps;
  values: unknown[];
}) {
  // Controls are only added, so each one's place names it for as long as the form shows.
  const [slots, setSlots] = useState(() => [...Array(Math.max(values.length, 1)).keys()]);
  return (
    <div className="flex flex-col gap-2">
      {slots.map((i) => (
        <Control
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
      ))}
      <Button
        variant="outline"
        size="sm"
        touch
        className="self-start"
        onClick={() => setSlots((s) => [...s, s.length])}
      >
        <PlusIcon aria-hidden />
        Add another
      </Button>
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
        <FieldLabel htmlFor={id} className="font-normal max-md:min-h-11 max-md:items-center">
          {option.label}
        </FieldLabel>
      </Field>
    );
  });
}

/** An address's six parts, each labelled, in two columns from 768 px. */
function Address({ control, value }: { control: ControlProps; value: unknown }) {
  const held = (value ?? {}) as Record<string, string | undefined>;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {addressParts.map((part, index) => {
        const id = index === 0 ? control.id : `${control.id}-${part}`;
        return (
          <Field key={part} className={index < 2 ? "md:col-span-2" : undefined}>
            <FieldLabel htmlFor={id} className="font-normal">
              {addressLabels[part]}
            </FieldLabel>
            <Input
              id={id}
              name={`${control.name}.${part}`}
              defaultValue={held[part] ?? ""}
              aria-invalid={control["aria-invalid"]}
              data-touch
            />
          </Field>
        );
      })}
    </div>
  );
}

const two = (n: number) => String(n).padStart(2, "0");
/** An instant as the browser's date and time field holds it, in the reader's time zone. */
const localTime = (instant: Date) =>
  `${instant.getFullYear()}-${two(instant.getMonth() + 1)}-${two(instant.getDate())}T${two(instant.getHours())}:${two(instant.getMinutes())}`;

/** What a control holds of a value as stored, for the reader to change. */
function heldText(type: string, value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value !== "object") {
    if (type === "timestamp") return localTime(new Date(String(value)));
    return String(value);
  }
  const held = value as Record<string, unknown>;
  return String(
    held.amount ?? held.option_id ?? held.record_id ?? held.actor_id ?? held.e164 ?? "",
  );
}

/** A value's control by its type (docs/client-architecture.md, starting a case). */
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
        <InputGroup className="max-md:h-11 md:max-w-64">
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
    case "actor_reference":
      return <RowChoice field={field} control={control} />;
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
      {options?.map((option) => (
        <NativeSelectOption key={option.id} value={option.id}>
          {option.label}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

function RowChoice({ field, control }: { field: ValueField; control: Choosing }) {
  const record = field.type === "record_reference";
  const rows = useQuery({
    ...records.listOptions({ object_id: field.objectId ?? "", limit: 200 }),
    enabled: record && field.objectId !== undefined,
  }).data?.items;
  const people = useQuery({ ...actorDirectory, enabled: !record }).data?.items;
  const options = record
    ? rows
        ?.filter((r) => r.id !== field.self)
        .map((r) => ({ id: r.id, label: recordName(r, r.facts[0]?.text ?? r.id).name }))
    : people?.filter((p) => p.kind === "member").map((p) => ({ id: p.id, label: p.display_name }));
  // Drawn again once read, so the value held is chosen.
  return <Choose key={options ? "read" : "reading"} control={control} options={options} />;
}
