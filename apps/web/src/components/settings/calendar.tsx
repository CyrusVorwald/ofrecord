import { Button } from "@ofrecord/ui/components/button";
import { FieldLegend, FieldSet } from "@ofrecord/ui/components/field";
import { useForm } from "@tanstack/react-form";
import { useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorMessage } from "@/components/error-message";
import { Check, Select, selectOptions, TextField, useProblems } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { Section } from "@/components/section";
import { TimeZonePicker } from "@/components/time-zone-picker";
import {
  calendarSentence,
  holidayOptions,
  suggestedCalendar,
  type WorkingCalendar,
  weekdays,
} from "@/lib/calendar";
import { formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
import { useRoundKey, useWrite } from "@/lib/writes";
import { useOfflineReason } from "./settings-layout";

/**
 * The Organization's working calendar (docs/client-architecture.md, Settings): one sentence,
 * "Deadlines count in America/New_York, Monday to Friday, skipping US federal holidays." Until an
 * owner confirms one, the sentence is the browser's zone, Monday to Friday, and US federal holidays,
 * filled in already, with Confirm and Change; once confirmed, the sentence with Change, which opens
 * the calendar's fields in a dialog over the page. Anyone who may not change it reads the sentence
 * alone.
 */
export function CalendarSection({
  calendar,
  manages,
}: {
  calendar: WorkingCalendar | null;
  manages: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const shown = calendar ?? suggestedCalendar();
  const save = useWrite("update-organization-settings", {
    // Deadlines in business days and from a fact count in it, so every case reads again.
    invalidates: [keys.organizationSettings(), keys.lists("cases"), keys.lists("assignments")],
  });
  const offline = useOfflineReason();
  if (!manages)
    return (
      <Section title="Working calendar">
        <p>
          {calendar
            ? calendarSentence(calendar)
            : "Deadlines count in UTC, every day, until an organization owner confirms a working calendar."}
        </p>
      </Section>
    );
  const setOpen = (open: boolean) => {
    // A refusal belongs to the dialog it answered, so it never shows again on the next Change.
    save.reset();
    setEditing(open);
  };
  return (
    <Section title="Working calendar">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-col gap-1">
          <p>{calendarSentence(shown)}</p>
          {!calendar && (
            <p className="text-muted-foreground">
              Until you confirm it, deadlines count in UTC, every day.
            </p>
          )}
        </div>
        <div className="flex gap-2">
          {!calendar && (
            <CommandButton
              touch
              pending={save.isPending && !editing}
              aria-describedby={offline}
              onClick={() => save.mutate({ calendar: shown })}
            >
              Confirm
            </CommandButton>
          )}
          <FormDialog
            open={editing}
            onOpenChange={setOpen}
            title="Working calendar"
            description="Deadlines in business days count on these days, in this zone."
            trigger={
              <Button variant="outline" touch aria-label="Change the working calendar">
                Change
              </Button>
            }
          >
            <CalendarForm initial={shown} save={save} onDone={() => setEditing(false)} />
          </FormDialog>
        </div>
      </div>
      {save.error && !editing && <ErrorMessage error={save.error} />}
      {calendar && <Recompute />}
    </Section>
  );
}

const calendarPaths = (id: string): [string, string][] => [
  ["calendar.time_zone", `${id}-time-zone`],
  ["calendar.working_days", `${id}-day-1`],
  ["calendar.closed_days", `${id}-closed-day`],
];

/**
 * The calendar's three parts as fields: the zone, chosen by typing; the working days, a checkbox
 * each in the week's order; and the holidays, with the organization's own closed days. Save sends
 * them, and the server's problems show at their fields, focus on the first.
 */
function CalendarForm({
  initial,
  save,
  onDone,
}: {
  initial: WorkingCalendar;
  save: ReturnType<typeof useWrite<"update-organization-settings">>;
  onDone: () => void;
}) {
  const id = "calendar";
  const round = useRoundKey();
  const form = useForm({
    defaultValues: initial,
    onSubmit: ({ value }) =>
      round.send((key) => save.mutateAsync({ calendar: value }, key)).then(onDone),
  });
  const { problems, unshown } = useProblems(save.error, calendarPaths(id));
  const problem = (path: string) => problems[`calendar.${path}`];
  return (
    <DialogForm
      form={form}
      label="Working calendar"
      act="Save calendar"
      pending={save.isPending}
      error={unshown}
    >
      <div className="grid gap-4 md:grid-cols-2">
        <form.Field name="time_zone">
          {(field) => (
            <TimeZonePicker
              id={`${id}-time-zone`}
              label="Time zone"
              value={field.state.value}
              problem={problem("time_zone")}
              onChange={field.handleChange}
            />
          )}
        </form.Field>
        <form.Field name="holidays">
          {(field) => (
            <Select
              id={`${id}-holidays`}
              label="Holidays"
              value={field.state.value}
              onChange={(holidays) => field.handleChange(holidays as WorkingCalendar["holidays"])}
            >
              {selectOptions(holidayOptions)}
            </Select>
          )}
        </form.Field>
      </div>
      <form.Field name="working_days">
        {(field) => {
          const days = new Set(field.state.value);
          const toggle = (day: number, on: boolean) => {
            const next = new Set(days);
            if (on) next.add(day);
            else next.delete(day);
            field.handleChange([...next].sort((a, b) => a - b));
          };
          return (
            <FieldSet data-invalid={problem("working_days") ? true : undefined}>
              <FieldLegend variant="label">Working days</FieldLegend>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {weekdays.map(([day, name]) => (
                  <Check
                    key={day}
                    id={`${id}-day-${day}`}
                    label={name}
                    checked={days.has(day)}
                    onChange={(on) => toggle(day, on)}
                  />
                ))}
              </div>
              {problem("working_days") && (
                <p className="text-destructive">{problem("working_days")}</p>
              )}
            </FieldSet>
          );
        }}
      </form.Field>
      <form.Field name="closed_days">
        {(field) => (
          <ClosedDays
            days={field.state.value}
            problem={problem("closed_days")}
            onChange={field.handleChange}
          />
        )}
      </form.Field>
    </DialogForm>
  );
}

/**
 * The Organization's own closed days besides the holidays, as Jira, Zendesk, and Freshservice list
 * them: each listed by its date with Remove, and a date field with Add under them. Kept sorted and
 * once each; they are saved with the rest of the calendar.
 */
function ClosedDays({
  days,
  problem,
  onChange,
}: {
  days: string[];
  problem: string | undefined;
  onChange: (days: string[]) => void;
}) {
  const [adding, setAdding] = useState("");
  const add = () => {
    if (adding && !days.includes(adding)) onChange([...days, adding].sort());
    setAdding("");
  };
  return (
    <FieldSet data-invalid={problem ? true : undefined}>
      <FieldLegend variant="label">Closed days</FieldLegend>
      {days.length > 0 && (
        <ul className="flex flex-col">
          {days.map((day) => {
            const named = formatDate(`${day}T00:00:00Z`);
            return (
              <li key={day} className="flex items-center justify-between gap-2">
                <span>{named}</span>
                <Button
                  type="button"
                  variant="ghost"
                  touch
                  aria-label={`Remove ${named}`}
                  onClick={() => onChange(days.filter((d) => d !== day))}
                >
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex items-end gap-2">
        <TextField
          id="calendar-closed-day"
          label="Add a closed day"
          type="date"
          value={adding}
          problem={problem}
          description="A day the organization closes besides its holidays, such as an extra day off by executive order."
          onChange={(event) => setAdding(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            add();
          }}
        />
        <Button type="button" variant="outline" touch disabled={!adding} onClick={add}>
          Add
        </Button>
      </div>
    </FieldSet>
  );
}

/**
 * A change of the calendar reaches only cases started after it, so open deadlines keep the day
 * they were set; an owner may count them again in it, which the audit log records with how many
 * moved (docs/process-definition.md, Deadlines). Recompute asks the server what would move, then
 * asks first in a dialog naming how many, when any would.
 */
function Recompute() {
  const preview = useWrite("recompute-deadlines", { invalidates: [] });
  const recompute = useWrite("recompute-deadlines", {
    invalidates: [keys.lists("cases"), keys.lists("assignments")],
  });
  const offline = useOfflineReason();
  const [plan, setPlan] = useState<{ cases: number; moved: number } | null>(null);
  const done = recompute.data;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return (
    <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
      <p className="text-muted-foreground" role="status">
        {done
          ? `${done.moved} open ${done.moved === 1 ? "deadline" : "deadlines"} moved in ${done.cases} ${done.cases === 1 ? "case" : "cases"}.`
          : plan
            ? "No open deadline would move."
            : "A change reaches cases started after it. Open deadlines keep the day they were set."}
      </p>
      <CommandButton
        variant="ghost"
        touch
        pending={preview.isPending}
        aria-describedby={offline}
        onClick={() => preview.mutate({ dry_run: true }, { onSuccess: setPlan })}
      >
        Recompute open deadlines
      </CommandButton>
      {preview.error && <ErrorMessage error={preview.error} />}
      <ConfirmDialog
        open={plan !== null && plan.moved > 0}
        title="Recompute open deadlines?"
        text={
          plan
            ? `This moves ${plural(plan.moved, "open deadline", "open deadlines")} in ${plural(plan.cases, "case", "cases")} to the days they fall on in this calendar.`
            : ""
        }
        action={plan ? `Move ${plural(plan.moved, "deadline", "deadlines")}` : "Move deadlines"}
        destructive={false}
        pending={recompute.isPending}
        error={recompute.error}
        describedBy={offline}
        onCancel={() => {
          recompute.reset();
          setPlan(null);
        }}
        onConfirm={() => recompute.mutate({}, { onSuccess: () => setPlan(null) })}
      />
    </div>
  );
}
