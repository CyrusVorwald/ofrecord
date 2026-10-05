import type { FormSchema } from "@ofrecord/schemas";
import { type AttributeTypeName, formFieldTypes } from "@ofrecord/schemas/lists";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Textarea } from "@ofrecord/ui/components/textarea";
import {
  type CardStack,
  ClosedCard,
  fieldId,
  focusAfterRemoving,
  movesOf,
  OpenCard,
  partActions,
} from "@/components/card-stack";
import { FieldProblem } from "@/components/field-problem";
import { OptionsEditor } from "@/components/objects/options-editor";
import { Check, Select, TextField } from "@/components/settings/fields";
import {
  type Field as FormField,
  type FormProblems,
  moveField,
  ownTo,
  removeField,
  updateField,
} from "@/lib/form-draft";
import { attributeTypeLabels } from "@/lib/format";
import type { Attribute } from "@/lib/tables";
import { UNNAMED } from "./form-preview";

/** What a field's card needs of the editor around it: the stack's, and the draft's. */
export interface FormEditing extends CardStack {
  definition: FormSchema;
  change: (edit: (schema: FormSchema) => FormSchema) => void;
  /** Every slug a version of the form has held: a field with one keeps its type. */
  saved: ReadonlySet<string>;
  problems: FormProblems;
  /** The attributes a field may save to: each one every process taking the form in has. */
  targets: Attribute[];
}

/** Whether `a` takes the field's values: one of its type, holding every option the field offers. */
const fits = (a: Attribute, field: FormField) =>
  a.type === field.type &&
  (field.options ?? []).every((o) =>
    ((a.config.options as { id: string }[] | undefined) ?? []).some((p) => p.id === o.id),
  );

export function FieldSummary({ field, targets }: { field: FormField; targets: Attribute[] }) {
  const savesTo = targets.find((a) => a.slug === field.attribute)?.name ?? field.attribute;
  const facts = [
    attributeTypeLabels[field.type as AttributeTypeName],
    field.required && "Required",
    field.attribute && `Saves to ${savesTo}`,
  ].filter(Boolean);
  return (
    <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <span className="min-w-0 font-medium break-words">{field.label || UNNAMED}</span>
      <span className="text-muted-foreground">
        <span className="sr-only"> · </span>
        {facts.join(" · ")}
      </span>
    </span>
  );
}

export function FieldCard({ slug, editing }: { slug: string; editing: FormEditing }) {
  const { definition, change, problems } = editing;
  const index = definition.fields.findIndex((f) => f.slug === slug);
  const field = definition.fields[index] as FormField;
  const marked = problems.fields[index] ?? {};
  const { moves, move } = movesOf(editing, slug, moveField);
  if (editing.openId !== slug)
    return (
      <ClosedCard id={slug} stack={editing} move={move} className="flex flex-col gap-0.5">
        <FieldSummary field={field} targets={editing.targets} />
        {Object.values(marked).map((message) => (
          <span key={message} className="text-destructive">
            {message}
          </span>
        ))}
      </ClosedCard>
    );
  const update = (patch: Partial<FormField>) => change((s) => updateField(s, slug, patch));
  const remove = () => {
    change((s) => removeField(s, slug));
    focusAfterRemoving(
      editing,
      definition.fields.map((f) => f.slug),
      slug,
      "add-field",
    );
  };
  const saved = editing.saved.has(slug);
  return (
    <OpenCard
      id={slug}
      stack={editing}
      label={field.label || UNNAMED}
      name={field.label}
      nameLabel="Label"
      onName={(label) => update({ label })}
      nameProblem={marked.label}
      actions={partActions(slug, moves, move, remove)}
    >
      {saved ? (
        <TextField
          id={fieldId(slug, "type")}
          label="Type"
          value={attributeTypeLabels[field.type as AttributeTypeName]}
          readOnly
          problem={marked.type}
        />
      ) : (
        <Select
          id={fieldId(slug, "type")}
          label="Type"
          value={field.type}
          problem={marked.type}
          onChange={(type) => update({ type: type as FormField["type"] })}
        >
          {formFieldTypes.map((t) => (
            <NativeSelectOption key={t} value={t}>
              {attributeTypeLabels[t]}
            </NativeSelectOption>
          ))}
        </Select>
      )}
      <Check
        id={fieldId(slug, "required")}
        label="Required"
        checked={field.required ?? false}
        onChange={(required) => update({ required })}
      />
      <Field data-invalid={marked.description ? true : undefined} className="md:col-span-2">
        <FieldLabel htmlFor={fieldId(slug, "description")}>Description</FieldLabel>
        <Textarea
          id={fieldId(slug, "description")}
          value={field.description ?? ""}
          onChange={(event) => update({ description: event.target.value })}
          aria-invalid={marked.description ? true : undefined}
          aria-describedby={
            marked.description ? `${fieldId(slug, "description")}-error` : undefined
          }
          className="text-foreground"
        />
        <FieldProblem id={fieldId(slug, "description")} problem={marked.description} />
      </Field>
      {/* Any option is removable, since an earlier answer reads its labels through its own version. */}
      {ownTo[field.type] === "options" && (
        <OptionsEditor
          id={fieldId(slug, "options")}
          options={field.options ?? []}
          onChange={(options) => update({ options })}
          problem={marked.options}
          {...(problems.options[index] === undefined ? {} : { invalid: problems.options[index] })}
        />
      )}
      {field.type === "currency" && (
        <TextField
          id={fieldId(slug, "currency")}
          label="Currency"
          placeholder="USD"
          value={field.currency ?? ""}
          onChange={(event) => update({ currency: event.target.value })}
          problem={marked.currency}
          spellCheck={false}
        />
      )}
      <Select
        id={fieldId(slug, "attribute")}
        label="Saves to"
        value={field.attribute ?? ""}
        problem={marked.attribute}
        onChange={(attribute) => update({ attribute })}
      >
        <NativeSelectOption value="">Nowhere</NativeSelectOption>
        {editing.targets
          .filter((a) => fits(a, field))
          .map((a) => (
            <NativeSelectOption key={a.id} value={a.slug}>
              {a.name}
            </NativeSelectOption>
          ))}
      </Select>
    </OpenCard>
  );
}
