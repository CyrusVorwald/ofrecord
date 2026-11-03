import { Button } from "@ofrecord/ui/components/button";
import { FieldLegend, FieldSet } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import { XIcon } from "lucide-react";
import { AddButton } from "@/components/card-stack";
import { FieldProblem } from "@/components/field-problem";
import { useFocusOn } from "@/lib/focus";
import { uniqueId } from "@/lib/process-draft";

export interface ChoiceOption {
  id: string;
  label: string;
}

/** The options a choice attribute's config holds, none when it holds none. */
export const optionsOf = (config: Record<string, unknown> | undefined) =>
  (config?.options ?? []) as ChoiceOption[];

/**
 * A choice's options, each a label to type, in their order (docs/data-model.md, Attribute types):
 * Add option, or Enter in a label, adds one with focus in its label, its id minted from "option"
 * and never shown, so a rename keeps it; Remove shows on an option `removable` allows, any by
 * default, and puts focus on the next label, else the one before, else Add option. The server's
 * problem with them shows under the group, marking the label at `invalid` when it names one.
 */
export function OptionsEditor({
  id,
  options,
  onChange,
  removable = () => true,
  problem,
  invalid,
}: {
  id: string;
  options: ChoiceOption[];
  onChange: (options: ChoiceOption[]) => void;
  removable?: (optionId: string) => boolean;
  problem?: string | undefined;
  invalid?: number;
}) {
  const focusOn = useFocusOn();
  const labelId = (optionId: string) => `${id}-${optionId}`;
  const add = () => {
    const optionId = uniqueId(
      "option",
      options.map((o) => o.id),
    );
    onChange([...options, { id: optionId, label: "" }]);
    focusOn(labelId(optionId));
  };
  const remove = (index: number) => {
    const next = options[index + 1] ?? options[index - 1];
    onChange(options.filter((_, i) => i !== index));
    focusOn(next ? labelId(next.id) : `${id}-add`);
  };
  return (
    <FieldSet
      aria-describedby={problem ? `${id}-error` : undefined}
      data-invalid={problem ? true : undefined}
      className="gap-2 md:col-span-2"
    >
      <FieldLegend variant="label">Options</FieldLegend>
      <ul className="flex flex-col gap-2">
        {options.map((option, index) => (
          <li key={option.id} className="flex items-center gap-2">
            <Input
              id={labelId(option.id)}
              aria-label={`Option ${index + 1}`}
              value={option.label}
              onChange={(event) =>
                onChange(
                  options.map((o) =>
                    o.id === option.id ? { ...o, label: event.target.value } : o,
                  ),
                )
              }
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                add();
              }}
              aria-invalid={index === invalid || undefined}
              aria-describedby={index === invalid ? `${id}-error` : undefined}
              autoComplete="off"
              data-touch
              className="text-foreground"
            />
            {removable(option.id) && (
              <Button
                variant="ghost"
                size="icon"
                touch
                aria-label={`Remove option ${index + 1}`}
                onClick={() => remove(index)}
              >
                <XIcon aria-hidden />
              </Button>
            )}
          </li>
        ))}
      </ul>
      <AddButton id={`${id}-add`} onClick={add}>
        Add option
      </AddButton>
      <FieldProblem id={id} problem={problem} />
    </FieldSet>
  );
}
