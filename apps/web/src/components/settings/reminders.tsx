import { Button } from "@ofrecord/ui/components/button";
import { useForm } from "@tanstack/react-form";
import { useState } from "react";
import { useProblems } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { NumberField } from "@/components/number-field";
import { Section } from "@/components/section";
import type { Output } from "@/lib/api";
import { type RemindersSetting, remindersSentence } from "@/lib/calendar";
import { keys } from "@/lib/keys";
import { useRoundKey, useWrite } from "@/lib/writes";

type Settings = Output<"get-organization-settings">;
/** The form's numbers, each empty while emptied, never 0. */
type Values = Record<keyof RemindersSetting, number | undefined>;
const fields: [keyof RemindersSetting, string][] = [
  ["first_after_days", "First after business days"],
  ["every_days", "Then every business days"],
  ["warn_before_days", "Warn business days before"],
  ["max", "At most"],
];

/**
 * The Organization's default reminders (docs/client/settings.md, Settings): one sentence, the
 * deployment's until an owner sets their own, with Change; a Process may set its own in its editor.
 * Change opens the three numbers and the cap in a dialog over the page; Save sends them, and "Use
 * the default" unsets them.
 */
export function RemindersSection({ settings, manages }: { settings: Settings; manages: boolean }) {
  const [editing, setEditing] = useState(false);
  const shown = settings.reminders ?? settings.reminders_default;
  const save = useWrite("update-organization-settings", {
    invalidates: [keys.organizationSettings()],
  });
  const setOpen = (open: boolean) => {
    save.reset();
    setEditing(open);
  };
  return (
    <Section title="Reminders">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <p>{remindersSentence(shown)} A process may set its own.</p>
        {manages && (
          <FormDialog
            open={editing}
            onOpenChange={setOpen}
            title="Reminders"
            description="Each process that sets none of its own sends these."
            trigger={
              <Button variant="outline" touch aria-label="Change the reminders">
                Change
              </Button>
            }
          >
            <RemindersForm
              initial={shown}
              stored={settings.reminders !== null}
              save={save}
              onDone={() => setEditing(false)}
            />
          </FormDialog>
        )}
      </div>
    </Section>
  );
}

/** The three numbers and the cap as number fields, the server's problems at each, focus on the first. */
function RemindersForm({
  initial,
  stored,
  save,
  onDone,
}: {
  initial: RemindersSetting;
  stored: boolean;
  save: ReturnType<typeof useWrite<"update-organization-settings">>;
  onDone: () => void;
}) {
  const round = useRoundKey();
  const form = useForm({
    defaultValues: initial as Values,
    // Sent as they are: the browser's contract check refuses an emptied number before it is sent,
    // in the server's words at its field (lib/api.ts), so the cast to the write's input is safe.
    onSubmit: ({ value }) =>
      round
        .send((key) => save.mutateAsync({ reminders: value as RemindersSetting }, key))
        .then(onDone),
  });
  const { problems, unshown } = useProblems(
    save.error,
    fields.map(([field]) => [`reminders.${field}`, `reminders-${field}`]),
  );
  return (
    <DialogForm
      form={form}
      label="Reminders"
      act="Save reminders"
      pending={save.isPending}
      error={unshown}
      secondary={
        stored && (
          <Button
            type="button"
            variant="ghost"
            touch
            disabled={save.isPending}
            onClick={() => save.mutate({ reminders: null }, { onSuccess: onDone })}
          >
            Use the default
          </Button>
        )
      }
    >
      <div className="grid grid-cols-2 gap-3">
        {fields.map(([name, label]) => (
          <form.Field key={name} name={name}>
            {(field) => (
              <NumberField
                id={`reminders-${name}`}
                label={label}
                min={name === "first_after_days" || name === "every_days" ? 1 : 0}
                step={1}
                inputMode="numeric"
                value={field.state.value}
                onValue={field.handleChange}
                problem={problems[`reminders.${name}`]}
              />
            )}
          </form.Field>
        ))}
      </div>
    </DialogForm>
  );
}
