import type { ProcessDefinition } from "@ofrecord/schemas";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useSuspenseQuery } from "@tanstack/react-query";
import { type FocusEvent, useEffect, useRef, useState } from "react";
import { Select } from "@/components/fields";
import { NumberField } from "@/components/number-field";
import type { RemindersSetting } from "@/lib/calendar";
import { setReminders } from "@/lib/process-draft";
import { organizationSettingsOptions } from "@/lib/tables";

type Reminders = NonNullable<ProcessDefinition["reminders"]>;

/** The Organization's reminders under the definition's names. */
const fromSetting = (r: RemindersSetting): Reminders => ({
  firstAfterDays: r.first_after_days,
  everyDays: r.every_days,
  warnBeforeDays: r.warn_before_days,
  max: r.max,
});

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
  // Any member may read the settings, and the edit route's loader has, so this never suspends.
  const settings = useSuspenseQuery(organizationSettingsOptions).data;
  // Own reminders start from the Organization's default: its own, else the deployment's.
  const start = fromSetting(settings.reminders ?? settings.reminders_default);
  const deployment = settings.reminders_default.max;
  // The reminders typed into the fields here last, so a cap typed as 0 keeps them open under "Set
  // for this process" while the person types, though 0 sends none, until focus has left the
  // fields. Anything else the draft holds, after Undo or a move onto another version, says the
  // choice: the check is by identity on purpose, so only the very object typed here holds it.
  const [typed, setTyped] = useState<Reminders>();
  const choice = !own ? "default" : own.max === 0 && own !== typed ? "none" : "own";
  // Leaving the fields clears `typed` once the press or key that moved focus has ended: cleared at
  // the blur, the fields would close under a mouse press before its click, and the control below
  // them would move up and miss it (quality web-17, a). Focus coming back cancels the clear.
  const pending = useRef<() => void>(undefined);
  const cancel = () => pending.current?.();
  useEffect(() => () => pending.current?.(), []);
  const leave = (event: FocusEvent<HTMLFieldSetElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    cancel();
    const grid = event.currentTarget;
    const off = new AbortController();
    // A press that began inside the fields, on a label or the gap between them, keeps them: the
    // label then focuses its input, and the grid's onFocus cancels.
    const clear = (e: Event) => {
      if (grid.contains(e.target as Node)) return;
      off.abort();
      setTyped(undefined);
    };
    for (const type of ["click", "keyup"])
      window.addEventListener(type, clear, { capture: true, signal: off.signal });
    pending.current = () => off.abort();
  };
  const set = (reminders: Reminders | undefined) => change((def) => setReminders(def, reminders));
  const choose = (value: string) => {
    setTyped(undefined);
    if (value === "default") set(undefined);
    // An emptied field is left out of `own`, so the start fills it rather than carrying the gap.
    else if (value === "none") set({ ...start, ...own, max: 0 });
    // A default of none still starts reminders that send: the deployment's cap.
    else set({ ...start, ...own, max: own?.max || start.max || deployment });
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
        const next = (n === undefined ? rest : { ...rest, [field]: n }) as Reminders;
        setTyped(next);
        set(next);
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
      {choice === "own" && (
        // One group, named Reminders by the select's label, so a screen reader entering a field
        // hears whose it is; its focus leaving or coming back is the four fields'.
        <fieldset
          aria-labelledby="process-reminders-label"
          className="grid min-w-0 grid-cols-2 gap-3 md:grid-cols-4"
          onBlur={leave}
          onFocus={cancel}
        >
          {count("firstAfterDays", "First after business days", 1)}
          {count("everyDays", "Then every business days", 1)}
          {count("warnBeforeDays", "Warn business days before", 0)}
          {count("max", "At most", 1, `Leave empty for ${deployment}.`)}
        </fieldset>
      )}
    </div>
  );
}
