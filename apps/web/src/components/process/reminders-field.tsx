import type { ProcessDefinition } from "@ofrecord/schemas";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useState } from "react";
import { Select, TextField } from "@/components/fields";
import { setReminders } from "@/lib/process-draft";

type Reminders = NonNullable<ProcessDefinition["reminders"]>;

/** Where a Process's own reminders start: the deployment's, the template's starting values. */
const STARTING: Reminders = { firstAfterDays: 1, everyDays: 2, warnBeforeDays: 1, max: 5 };

/** A number field's value as the definition holds it, 0 when emptied for the check to mark. */
const numberOf = (value: string) => (value === "" ? 0 : Number(value));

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
  const count = (field: keyof Reminders, label: string, min: number) => (
    <TextField
      id={`process-reminders-${field}`}
      label={label}
      type="number"
      min={min}
      inputMode="numeric"
      value={own?.[field] ?? ""}
      onChange={(event) => own && set({ ...own, [field]: numberOf(event.target.value) })}
      problem={problems[`reminders.${field}`]}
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
          {count("max", "At most", 1)}
        </div>
      )}
    </div>
  );
}
