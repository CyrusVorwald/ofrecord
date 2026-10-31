import { type AttributeTypeName, attributeTypeNames } from "@ofrecord/schemas/lists";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@ofrecord/ui/components/combobox";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { InputGroupAddon } from "@ofrecord/ui/components/input-group";
import { typeIcons, typeLines } from "@/components/attribute-types";
import { FieldProblem } from "@/components/field-problem";
import { attributeTypeLabels } from "@/lib/format";

interface TypeOption {
  value: AttributeTypeName;
  label: string;
  line: string;
}

const options: TypeOption[] = attributeTypeNames.map((value) => ({
  value,
  label: attributeTypeLabels[value],
  line: typeLines[value],
}));

/** Whether `query` finds the type, by its name or by what it holds. */
const matches = (o: TypeOption, query: string) => {
  const q = query.trim().toLowerCase();
  return !q || o.label.toLowerCase().includes(q) || o.line.toLowerCase().includes(q);
};

/**
 * A new attribute's type (wave 7, OR-10), chosen by typing or with the arrows as Attio's type list
 * is: each type with its icon and what it holds in one line, Address "A postal address".
 */
export function TypePicker({
  id,
  value,
  onChange,
  problem,
}: {
  id: string;
  value: AttributeTypeName;
  onChange: (type: AttributeTypeName) => void;
  problem?: string | undefined;
}) {
  const chosen = options.find((o) => o.value === value) ?? null;
  const ChosenIcon = typeIcons[value];
  return (
    <Field data-invalid={problem ? true : undefined}>
      <FieldLabel htmlFor={id}>Type</FieldLabel>
      <Combobox
        items={options}
        value={chosen}
        autoHighlight
        onValueChange={(next: TypeOption | null) => next && onChange(next.value)}
        itemToStringLabel={(o: TypeOption) => o.label}
        isItemEqualToValue={(a: TypeOption, b: TypeOption) => a.value === b.value}
        filter={(o: TypeOption, query: string) => query === chosen?.label || matches(o, query)}
      >
        <ComboboxInput
          id={id}
          // The field opens the list on a press; a second, unnamed control beside it would not help.
          showTrigger={false}
          // Base UI clears the field on Escape while its list is closed, and keeps the key; a type
          // is always chosen, so here Escape only closes, and the dialog around it hears it.
          onKeyDown={(event) => {
            if (
              event.key === "Escape" &&
              event.currentTarget.getAttribute("aria-expanded") !== "true"
            )
              event.preventBaseUIHandler();
          }}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${id}-error` : undefined}
          className="w-full max-md:h-11"
        >
          <InputGroupAddon align="inline-start">
            <ChosenIcon aria-hidden />
          </InputGroupAddon>
        </ComboboxInput>
        <ComboboxContent>
          <ComboboxEmpty>No type matches.</ComboboxEmpty>
          <ComboboxList aria-label="Types">
            {(o: TypeOption) => {
              const Icon = typeIcons[o.value];
              return (
                <ComboboxItem key={o.value} value={o} className="max-md:min-h-11">
                  <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate">{o.label}</span>{" "}
                    <span className="truncate text-xs text-muted-foreground">{o.line}</span>
                  </span>
                </ComboboxItem>
              );
            }}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      <FieldProblem id={id} problem={problem} />
    </Field>
  );
}
