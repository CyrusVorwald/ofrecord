import { Button } from "@ofrecord/ui/components/button";
import { useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { problemAt, TextField } from "@/components/fields";
import { Section } from "@/components/section";
import type { Output } from "@/lib/api";
import { type RemindersSetting, remindersSentence } from "@/lib/calendar";
import { keys } from "@/lib/keys";
import { useWrite } from "@/lib/writes";
import { useOfflineReason } from "./settings-layout";

type Settings = Output<"get-organization-settings">;
const fields: [keyof RemindersSetting, string][] = [
  ["first_after_days", "First after business days"],
  ["every_days", "Then every business days"],
  ["warn_before_days", "Warn business days before"],
  ["max", "At most"],
];

/**
 * The Organization's default reminders (docs/client-architecture.md, Settings): one sentence, the
 * deployment's until an owner sets their own, with Change; a Process may set its own in its editor.
 * Change opens the three numbers and the cap; Save sends them, and "Use the default" unsets them.
 */
export function RemindersSection({ settings, manages }: { settings: Settings; manages: boolean }) {
  const [editing, setEditing] = useState(false);
  const change = useRef<HTMLButtonElement>(null);
  const shown = settings.reminders ?? settings.reminders_default;
  const save = useWrite("update-organization-settings", {
    invalidates: [keys.organizationSettings()],
  });
  const offline = useOfflineReason();
  const close = () => {
    setEditing(false);
    requestAnimationFrame(() => change.current?.focus());
  };
  if (editing && manages)
    return (
      <Section title="Reminders">
        <RemindersForm
          initial={shown}
          stored={settings.reminders !== null}
          save={save}
          offline={offline}
          onDone={close}
        />
      </Section>
    );
  return (
    <Section title="Reminders">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <p>{remindersSentence(shown)} A process may set its own.</p>
        {manages && (
          <Button
            ref={change}
            variant="outline"
            data-touch
            aria-label="Change the reminders"
            onClick={() => setEditing(true)}
          >
            Change
          </Button>
        )}
      </div>
    </Section>
  );
}

/** The three numbers and the cap as number fields, the server's problems at each. */
function RemindersForm({
  initial,
  stored,
  save,
  offline,
  onDone,
}: {
  initial: RemindersSetting;
  stored: boolean;
  save: ReturnType<typeof useWrite<"update-organization-settings">>;
  offline: string | undefined;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const problem = (field: string) => problemAt(save.error, `reminders.${field}`);
  const shownElsewhere = fields.some(([f]) => problem(f));
  return (
    <form
      noValidate
      aria-label="Reminders"
      className="flex flex-col gap-4"
      onKeyDown={(event) => event.key === "Escape" && onDone()}
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate({ reminders: draft }, { onSuccess: onDone });
      }}
    >
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {fields.map(([field, label]) => (
          <TextField
            key={field}
            id={`reminders-${field}`}
            label={label}
            type="number"
            min={field === "first_after_days" || field === "every_days" ? 1 : 0}
            inputMode="numeric"
            value={draft[field]}
            onChange={(event) => setDraft({ ...draft, [field]: Number(event.target.value) })}
            problem={problem(field)}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <CommandButton type="submit" touch pending={save.isPending} aria-describedby={offline}>
          Save
        </CommandButton>
        {stored && (
          <Button
            type="button"
            variant="ghost"
            data-touch
            onClick={() => save.mutate({ reminders: null }, { onSuccess: onDone })}
          >
            Use the default
          </Button>
        )}
        <Button type="button" variant="ghost" data-touch onClick={onDone}>
          Cancel
        </Button>
      </div>
      {save.error && !shownElsewhere && <ErrorMessage error={save.error} />}
    </form>
  );
}
