import type { ProcessDefinition } from "@ofrecord/schemas";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useState } from "react";
import { Select } from "@/components/fields";
import { NumberField } from "@/components/number-field";
import { setReminders } from "@/lib/process-draft";

type Reminders = NonNullable<ProcessDefinition["reminders"]>;

/** Where a Process's own reminders start: the deployment's, the template's starting values. */
const STARTING: Reminders = { firstAfterDays: 1, everyDays: 2, warnBeforeDays: 1, max: 5 };

/**
 * A Process's reminders (docs/client/process-editor.md, The process editor): the Organization's
 * default, its own three numbers and cap, as DocuSign sets them per envelope, or none. The check
 * judges the numbers.
 */
export function RemindersField({
  definition,
  change,
  problems,
}: {
  definition: ProcessDefinition;
  change: (edit: (def: ProcessDefinition) => ProcessDefinition) => void;
  problems: Partial<Record<string, string>>;
}) {
  const own = definition.reminders;
  const [choice, setChoice] = useState(own ? (own.max === 0 ? "none" : "own") : "default");
  const set = (reminders: Reminders | undefined) => change((def) => setReminders(def, reminders));
  const choose = (value: string) => {
    setChoice(value);
    if (value === "default") set(undefined);
    else if (value === "none") set({ ...(own ?? STARTING), max: 0 });
    else set({ ...STARTING, ...own, max: own?.max || STARTING.max });
  };
  /**
   * One of the numbers; emptied, it is left out, so an emptied cap is the deployment's and an
   * emptied count is marked by the check, which requires it.
   */
  const count = (field: keyof Reminders, label: string, min: number, description?: string) => (
    <NumberField
      id={`process-reminders-${field}`}
      label={label}
      min={min}
      step={1}
      inputMode="numeric"
      value={own?.[field]}
      onValue={(n) => {
        if (!own) return;
        const { [field]: _, ...rest } = own;
        set((n === undefined ? rest : { ...rest, [field]: n }) as Reminders);
      }}
      problem={problems[`reminders.${field}`]}
      description={description}
    />
  );
  return (
    <div className="flex flex-col gap-3">
      <Select id="process-reminders" label="Reminders" value={choice} onChange={choose}>
        <NativeSelectOption value="default">The organization's default</NativeSelectOption>
        <NativeSelectOption value="own">Set for this process</NativeSelectOption>
        <NativeSelectOption value="none">None</NativeSelectOption>
      </Select>
      {choice === "own" && own && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {count("firstAfterDays", "First after business days", 1)}
          {count("everyDays", "Then every business days", 1)}
          {count("warnBeforeDays", "Warn business days before", 0)}
          {count("max", "At most", 1, `Leave empty for ${STARTING.max}.`)}
        </div>
      )}
    </div>
  );
}
