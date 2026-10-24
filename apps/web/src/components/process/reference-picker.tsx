import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxCollection,
  ComboboxContent,
  ComboboxGroup,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxValue,
  useComboboxAnchor,
} from "@ofrecord/ui/components/combobox";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { FieldProblem } from "@/components/field-problem";

export interface Option {
  value: string;
  label: string;
  group?: string;
}

/**
 * Several of what a definition refers to, each a chip with its own remove control, chosen from
 * `options` by typing; a value no option has, as the API may have saved, shows as it is.
 */
export function ReferencePicker({
  id,
  label,
  options,
  value,
  onChange,
  problem,
  className,
  labelHidden,
  placeholder,
  describedBy,
}: {
  id: string;
  label: string;
  /** For screen readers alone, where the form around it already names the field. */
  labelHidden?: boolean;
  options: Option[];
  value: string[];
  onChange: (value: string[]) => void;
  problem?: string | undefined;
  className?: string;
  /** Shown while nothing is chosen: what nothing chosen means. */
  placeholder?: string;
  /** The id of text beside it that says what nothing chosen means. */
  describedBy?: string | undefined;
}) {
  const anchor = useComboboxAnchor();
  const chosen = value.map((v) => options.find((o) => o.value === v) ?? { value: v, label: v });
  const groups = [...new Set(options.map((o) => o.group ?? ""))].map((group) => ({
    group,
    items: options.filter((o) => (o.group ?? "") === group),
  }));
  return (
    <Field data-invalid={problem ? true : undefined} className={className}>
      <FieldLabel htmlFor={id} className={labelHidden ? "sr-only" : undefined}>
        {label}
      </FieldLabel>
      <Combobox
        multiple
        autoHighlight
        items={groups}
        value={chosen}
        onValueChange={(next: Option[]) => onChange(next.map((o) => o.value))}
        itemToStringLabel={(o: Option) => o.label}
        isItemEqualToValue={(a: Option, b: Option) => a.value === b.value}
      >
        <ComboboxChips ref={anchor} className="text-foreground max-md:min-h-11">
          <ComboboxValue>
            {(values: Option[]) => (
              <>
                {values.map((o) => (
                  <ComboboxChip key={o.value} removeLabel={`Remove ${o.label}`}>
                    {o.label}
                  </ComboboxChip>
                ))}
                <ComboboxChipsInput
                  // Base UI clears every chip on Escape while the list is closed; here Escape only
                  // closes, and the card around it hears it.
                  onKeyDown={(event) => {
                    if (
                      event.key === "Escape" &&
                      event.currentTarget.getAttribute("aria-expanded") !== "true"
                    )
                      event.preventBaseUIHandler();
                  }}
                  id={id}
                  placeholder={value.length ? undefined : placeholder}
                  aria-label={label}
                  aria-invalid={problem ? true : undefined}
                  aria-describedby={
                    [problem && `${id}-error`, describedBy].filter(Boolean).join(" ") || undefined
                  }
                  className="max-md:min-h-11"
                />
              </>
            )}
          </ComboboxValue>
        </ComboboxChips>
        <ComboboxContent anchor={anchor}>
          <ComboboxList aria-label={label}>
            {(g: (typeof groups)[number]) => (
              <ComboboxGroup key={g.group} items={g.items}>
                {g.group && <ComboboxLabel>{g.group}</ComboboxLabel>}
                <ComboboxCollection>
                  {(o: Option) => (
                    <ComboboxItem key={o.value} value={o}>
                      {o.label}
                    </ComboboxItem>
                  )}
                </ComboboxCollection>
              </ComboboxGroup>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      <FieldProblem id={id} problem={problem} />
    </Field>
  );
}
