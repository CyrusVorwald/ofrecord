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
import { passEscapeWhenClosed } from "@/lib/combobox-keys";

export interface ChipOption {
  value: string;
  label: string;
  group?: string;
}

/**
 * Several of what a definition refers to, each a chip with its own remove control, chosen from
 * `options` by typing; a value no option has, as the API may have saved, shows as it is. A choice
 * or a removal sends the form a change from its input, as a native control does.
 */
export function ChipPicker({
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
  options: ChipOption[];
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
        onValueChange={(next: ChipOption[]) => {
          onChange(next.map((o) => o.value));
          // A choice sends the form a change from its input, as a native control's does, so a
          // problem at the field clears as it changes (`useProblems`).
          document.getElementById(id)?.dispatchEvent(new Event("change", { bubbles: true }));
        }}
        itemToStringLabel={(o: ChipOption) => o.label}
        isItemEqualToValue={(a: ChipOption, b: ChipOption) => a.value === b.value}
      >
        <ComboboxChips ref={anchor} className="text-foreground pointer-coarse:min-h-11">
          <ComboboxValue>
            {(values: ChipOption[]) => (
              <>
                {values.map((o) => (
                  <ComboboxChip key={o.value} removeLabel={`Remove ${o.label}`}>
                    {o.label}
                  </ComboboxChip>
                ))}
                <ComboboxChipsInput
                  onKeyDown={passEscapeWhenClosed}
                  id={id}
                  placeholder={value.length ? undefined : placeholder}
                  aria-label={label}
                  aria-invalid={problem ? true : undefined}
                  aria-describedby={
                    [problem && `${id}-error`, describedBy].filter(Boolean).join(" ") || undefined
                  }
                  className="pointer-coarse:min-h-11"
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
                  {(o: ChipOption) => (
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
