import type { FormSchema } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { PlusIcon } from "lucide-react";
import { useRef } from "react";
import {
  type CardStack,
  type Change,
  ClosedCard,
  fieldId,
  movesOf,
  OpenCard,
  partActions,
  removeCard,
} from "@/components/card-stack";
import { Check, Select, selectOptions, TextareaField, TextField } from "@/components/fields";
import { OptionsEditor, optionsOf } from "@/components/objects/options-editor";
import {
  type FieldKind,
  type Field as FormField,
  type FormProblems,
  fieldKinds,
  kindOfField,
  moveField,
  ownTo,
  removeField,
  updateField,
} from "@/lib/form-draft";
import { startingCurrency } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { Attribute } from "@/lib/tables";
import { UNNAMED } from "./form-preview";

/** What a field's card needs of the editor around it: the stack's, and the draft's. */
export interface FormEditing extends CardStack {
  definition: FormSchema;
  change: Change<FormSchema>;
  /** Every slug a version of the form has held: a field with one keeps its type. */
  saved: ReadonlySet<string>;
  problems: FormProblems;
  /** The attributes a field may save to: each one every process taking the form in has. */
  targets: Attribute[];
}

/** Whether `a` takes the field's values: one of its type, holding every option the field offers. */
const fits = (a: Attribute, field: FormField) =>
  a.type === field.type &&
  (field.options ?? []).every((o) => optionsOf(a.config).some((p) => p.id === o.id));

export function FieldSummary({ field, targets }: { field: FormField; targets: Attribute[] }) {
  const savesTo = targets.find((a) => a.slug === field.attribute)?.name ?? field.attribute;
  const facts = [
    kindOfField(field).label,
    field.required && "Required",
    field.attribute ? `Saves to ${savesTo}` : "Only on this form",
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
  const { moves, move } = movesOf(editing, slug, moveField, field.label || UNNAMED);
  const zone = useSession().organization.time_zone;
  const update = (patch: Partial<FormField>) =>
    change((s) => updateField(s, slug, patch, startingCurrency(zone)));
  // A Money field saving to a currency attribute takes its currency, the only one it holds (S4).
  const saveTo = (attribute: string) => {
    const held = (
      editing.targets.find((t) => t.slug === attribute)?.config as {
        currency?: string;
      } | null
    )?.currency;
    update({ attribute, ...(field.type === "currency" && held ? { currency: held } : {}) });
  };
  const remove = () =>
    removeCard(
      editing,
      {
        id: slug,
        name: `the field ${field.label || UNNAMED}`,
        order: definition.fields.map((f) => f.slug),
        fallback: "add-field",
      },
      (s) => removeField(s, slug),
    );
  if (editing.openId !== slug)
    return (
      // Required is a switch beside the closed card, one press, as Tally's toggle is (A23).
      <div className="flex items-start gap-3">
        <ClosedCard
          id={slug}
          stack={editing}
          move={move}
          remove={remove}
          className="flex min-w-0 flex-1 flex-col gap-0.5"
        >
          <FieldSummary field={field} targets={editing.targets} />
          {Object.values(marked).map((message) => (
            <span key={message} className="text-destructive">
              {message}
            </span>
          ))}
        </ClosedCard>
        <div className="shrink-0">
          <Check
            id={fieldId(slug, "required-closed")}
            label={
              <span>
                Required<span className="sr-only"> for {field.label || UNNAMED}</span>
              </span>
            }
            checked={field.required ?? false}
            onChange={(required) => update({ required })}
          />
        </div>
      </div>
    );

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
      <KindField
        id={fieldId(slug, "type")}
        field={field}
        saved={saved}
        problem={marked.type}
        onChange={(kind) =>
          update({ type: kind.type, multiline: "multiline" in kind ? true : undefined })
        }
      />
      <Check
        id={fieldId(slug, "required")}
        label="Required"
        checked={field.required ?? false}
        onChange={(required) => update({ required })}
      />
      <TextareaField
        id={fieldId(slug, "description")}
        label="Description"
        problem={marked.description}
        value={field.description ?? ""}
        onChange={(event) => update({ description: event.target.value })}
        className="md:col-span-2"
      />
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
        onChange={saveTo}
      >
        <NativeSelectOption value="">Only on this form</NativeSelectOption>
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

/**
 * What a field asks for (authoring A22, A23): any kind while the field is new; once saved its type
 * is fixed, as the answers kept read it, but a text field may still be one line or a paragraph.
 */
function KindField({
  id,
  field,
  saved,
  problem,
  onChange,
}: {
  id: string;
  field: FormField;
  saved: boolean;
  problem: string | undefined;
  onChange: (kind: FieldKind) => void;
}) {
  const offered = saved ? fieldKinds.filter((k) => k.type === field.type) : fieldKinds;
  if (offered.length === 1)
    return (
      <TextField id={id} label="Type" value={kindOfField(field).label} readOnly problem={problem} />
    );
  return (
    <Select
      id={id}
      label="Type"
      value={kindOfField(field).key}
      problem={problem}
      onChange={(key) => onChange(fieldKinds.find((k) => k.key === key) ?? fieldKinds[0])}
    >
      {selectOptions(offered.map((k) => [k.key, k.label]))}
    </Select>
  );
}

/**
 * Add field opens the kinds of question first (authoring A23), as Tally's "/" menu and Typeform's
 * Add content grid do: a menu anchored to the button, arrows and the first letters moving through
 * it, and the one chosen added with focus on its label, so a field is 2 presses and its label.
 */
export function AddFieldMenu({ onAdd }: { onAdd: (kind: FieldKind) => void }) {
  // The new field's label takes focus, not the button, as the menu closes on a choice.
  const chose = useRef(false);
  return (
    <DropdownMenu
      onOpenChange={(open: boolean) => {
        if (open) chose.current = false;
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button id="add-field" variant="outline" size="sm" touch className="self-start">
            <PlusIcon aria-hidden />
            Add field
          </Button>
        }
      />
      <DropdownMenuContent align="start" className="min-w-48" finalFocus={() => !chose.current}>
        {fieldKinds.map((kind) => (
          <DropdownMenuItem
            key={kind.key}
            onClick={() => {
              chose.current = true;
              onAdd(kind);
            }}
          >
            {kind.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
