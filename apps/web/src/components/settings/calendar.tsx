import { Button } from "@ofrecord/ui/components/button";
import { FieldLegend, FieldSet } from "@ofrecord/ui/components/field";
import { useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { Check, problemAt, Select, selectOptions, TextField } from "@/components/fields";
import { InlineConfirm } from "@/components/inline-confirm";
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
import { useWrite } from "@/lib/writes";
import { useOfflineReason } from "./settings-layout";

/**
 * The Organization's working calendar (docs/client-architecture.md, Settings): one sentence,
 * "Deadlines count in America/New_York, Monday to Friday, skipping US federal holidays." Until an
 * owner confirms one, the sentence is the browser's zone, Monday to Friday, and US federal holidays,
 * filled in already, with Confirm and Change; once confirmed, the sentence with Change. Anyone who
 * may not change it reads the sentence alone.
 */
export function CalendarSection({
  calendar,
  manages,
}: {
  calendar: WorkingCalendar | null;
  manages: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const change = useRef<HTMLButtonElement>(null);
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
  const close = () => {
    setEditing(false);
    requestAnimationFrame(() => change.current?.focus());
  };
  if (editing)
    return (
      <Section title="Working calendar">
        <CalendarForm
          initial={shown}
          save={save}
          onDone={close}
          onCancel={close}
          offline={offline}
        />
      </Section>
    );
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
              pending={save.isPending}
              aria-describedby={offline}
              onClick={() => save.mutate({ calendar: shown })}
            >
              Confirm
            </CommandButton>
          )}
          <Button
            ref={change}
            variant={calendar ? "outline" : "ghost"}
            data-touch
            aria-label="Change the working calendar"
            onClick={() => setEditing(true)}
          >
            Change
          </Button>
        </div>
      </div>
      {save.error && !editing && <ErrorMessage error={save.error} />}
      {calendar && <Recompute />}
    </Section>
  );
}

/**
 * The calendar's three parts as fields: the zone, a native select of every zone the browser knows;
 * the working days, a checkbox each in the week's order; and the holidays. Save sends them, and the
 * server's problems show at their fields.
 */
function CalendarForm({
  initial,
  save,
  onDone,
  onCancel,
  offline,
}: {
  initial: WorkingCalendar;
  save: ReturnType<typeof useWrite<"update-organization-settings">>;
  onDone: () => void;
  onCancel: () => void;
  offline: string | undefined;
}) {
  const [draft, setDraft] = useState(initial);
  const days = new Set(draft.working_days);
  const toggle = (day: number, on: boolean) => {
    const next = new Set(days);
    if (on) next.add(day);
    else next.delete(day);
    setDraft({ ...draft, working_days: [...next].sort((a, b) => a - b) });
  };
  const problem = (path: string) => problemAt(save.error, `calendar.${path}`);
  return (
    <form
      noValidate
      aria-label="Working calendar"
      className="flex flex-col gap-4"
      onKeyDown={(event) => event.key === "Escape" && onCancel()}
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate({ calendar: draft }, { onSuccess: onDone });
      }}
    >
      <div className="grid gap-4 md:grid-cols-2">
        <TimeZonePicker
          id="calendar-time-zone"
          label="Time zone"
          value={draft.time_zone}
          problem={problem("time_zone")}
          onChange={(time_zone) => setDraft({ ...draft, time_zone })}
        />
        <Select
          id="calendar-holidays"
          label="Holidays"
          value={draft.holidays}
          onChange={(holidays) =>
            setDraft({ ...draft, holidays: holidays as WorkingCalendar["holidays"] })
          }
        >
          {selectOptions(holidayOptions)}
        </Select>
      </div>
      <FieldSet data-invalid={problem("working_days") ? true : undefined}>
        <FieldLegend variant="label">Working days</FieldLegend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {weekdays.map(([day, name]) => (
            <Check
              key={day}
              id={`calendar-day-${day}`}
              label={name}
              checked={days.has(day)}
              onChange={(on) => toggle(day, on)}
            />
          ))}
        </div>
        {problem("working_days") && <p className="text-destructive">{problem("working_days")}</p>}
      </FieldSet>
      <ClosedDays
        days={draft.closed_days}
        problem={problem("closed_days")}
        onChange={(closed_days) => setDraft({ ...draft, closed_days })}
      />
      <div className="flex gap-2">
        <CommandButton type="submit" touch pending={save.isPending} aria-describedby={offline}>
          Save
        </CommandButton>
        <Button type="button" variant="ghost" data-touch onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {save.error &&
        !problem("time_zone") &&
        !problem("working_days") &&
        !problem("closed_days") && <ErrorMessage error={save.error} />}
    </form>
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
                  data-touch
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
        <Button type="button" variant="outline" data-touch disabled={!adding} onClick={add}>
          Add
        </Button>
      </div>
    </FieldSet>
  );
}

/**
 * A change of the calendar reaches only cases started after it, so open deadlines keep the day
 * they were set; an owner may count them again in it, which the audit log records with how many
 * moved (docs/process-definition.md, Deadlines).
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
  if (plan && plan.moved > 0)
    return (
      <InlineConfirm
        text={`This moves ${plural(plan.moved, "open deadline", "open deadlines")} in ${plural(plan.cases, "case", "cases")} to the days they fall on in this calendar.`}
        action={`Move ${plural(plan.moved, "deadline", "deadlines")}`}
        destructive={false}
        pending={recompute.isPending}
        error={recompute.error}
        describedBy={offline}
        onCancel={() => setPlan(null)}
        onConfirm={() => recompute.mutate({}, { onSuccess: () => setPlan(null) })}
      />
    );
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
    </div>
  );
}
