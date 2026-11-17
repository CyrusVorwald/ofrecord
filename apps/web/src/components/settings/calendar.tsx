import { Button } from "@ofrecord/ui/components/button";
import { FieldLegend, FieldSet } from "@ofrecord/ui/components/field";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorMessage } from "@/components/error-message";
import { FieldProblem } from "@/components/field-problem";
import { Check, Select, selectOptions, TextField, useProblems } from "@/components/fields";
import { Section } from "@/components/section";
import { TimeZonePicker } from "@/components/time-zone-picker";
import {
  calendarSentence,
  holidayOptions,
  type WorkingCalendar,
  weekdays,
  workingDaysWords,
} from "@/lib/calendar";
import { counted, formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
import { useUndoableWrite, useWrite } from "@/lib/writes";
import { useOfflineReason } from "./settings-layout";

/** One part of the working calendar, as each control sends it (review S4). */
type Part = Partial<WorkingCalendar>;

/** What a toast says of one part saved, by what it changed. */
function changedWords(was: WorkingCalendar, part: Part): string {
  if (part.time_zone) return `Deadlines now count in ${part.time_zone}`;
  if (part.holidays)
    return part.holidays === "none"
      ? "Deadlines now skip no holidays"
      : `Deadlines now skip ${holidayOptions.find(([h]) => h === part.holidays)?.[1] ?? "holidays"}`;
  if (part.closed_days) {
    const added = part.closed_days.find((d) => !was.closed_days.includes(d));
    if (added) return `Deadlines now skip ${formatDate(added)}`;
    const removed = was.closed_days.find((d) => !part.closed_days?.includes(d));
    if (removed) return `Deadlines now count ${formatDate(removed)}`;
  }
  return `Deadlines now count ${workingDaysWords(part.working_days ?? was.working_days)}`;
}

/** The part of `calendar` a change of `part` replaces, which its Undo sends back. */
const before = (calendar: WorkingCalendar, part: Part): Part =>
  Object.fromEntries(Object.keys(part).map((k) => [k, calendar[k as keyof WorkingCalendar]]));

/**
 * The Organization's working calendar (docs/client/settings.md, Settings), set when the
 * organization was made (owner, 22 October): the sentence in force, then, for whoever may change
 * it, each part saved on its own as Linear saves a setting, said in a toast with Undo: the time
 * zone, the working days, the holidays, and the closed days. Each control sends its own part
 * alone, which the server merges, the controls wait while one is saving, the time zone, the
 * holidays and the working days showing the change being saved, greyed, with "Saving…" under them
 * (D-2), and an Undo sends back only the part its change replaced (review S4). A change reaches cases started after it; when
 * open deadlines would move, the section says how many with Move them, the one confirmed step
 * (`recompute-deadlines`). Anyone who may not change it reads the sentence alone.
 */
export function CalendarSection({
  calendar,
  manages,
}: {
  calendar: WorkingCalendar;
  manages: boolean;
}) {
  const offline = useOfflineReason();
  const queryClient = useQueryClient();
  // The open deadlines a change leaves on an earlier calendar: the dry run, once per save.
  const preview = useWrite("recompute-deadlines", { invalidates: [] });
  const ask = () => preview.mutate({ dry_run: true });
  // What the part being saved replaced, read by its toast's Undo: one save at a time.
  const replaced = useRef<{ was: WorkingCalendar; part: Part } | null>(null);
  const save = useUndoableWrite("update-organization-settings", {
    // Deadlines in business days and from a fact count in it, so every case reads again.
    invalidates: [keys.organizationSettings(), keys.lists("cases"), keys.lists("assignments")],
    undo: (input) => {
      const at = replaced.current;
      if (!at || !input.calendar) return undefined;
      const back = before(at.was, at.part);
      return {
        title: changedWords(at.was, at.part),
        revert: async (send) => {
          await send("update-organization-settings", { calendar: back });
          ask();
        },
      };
    },
  });
  const set = (part: Part) => {
    replaced.current = { was: calendar, part };
    save.mutate(
      { calendar: part },
      {
        onSuccess: (settings) => {
          // The next control reads the calendar this save answered, before the list refetches.
          queryClient.setQueryData(keys.organizationSettings(), settings);
          ask();
        },
      },
    );
  };
  const waiting = offline !== undefined || save.isPending;
  // While a part saves, its change from the write's own input, greyed with "Saving…" (D-2); the
  // sentence at the top stays the calendar in force.
  const part = save.isPending ? save.variables?.input.calendar : undefined;
  const shown = {
    time_zone: part?.time_zone ?? calendar.time_zone,
    holidays: part?.holidays ?? calendar.holidays,
    working_days: part?.working_days ?? calendar.working_days,
  };
  const days = new Set(shown.working_days);
  // Each part's refusal at its controls, focus going to the first on each answer (D-9).
  const { problems, unshown } = useProblems(save.error, [
    ["calendar.time_zone", "calendar-time-zone"],
    ["calendar.working_days", "calendar-day-1"],
    ["calendar.closed_days", "calendar-closed-day"],
  ]);
  const workingDays = problems["calendar.working_days"];
  return (
    <Section title="Working calendar">
      <p role="status">{calendarSentence(calendar)}</p>
      {manages && (
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 md:grid-cols-2">
            <TimeZonePicker
              id="calendar-time-zone"
              label="Time zone"
              value={shown.time_zone}
              problem={problems["calendar.time_zone"]}
              disabled={waiting}
              onChange={(time_zone) => set({ time_zone })}
            />
            <Select
              id="calendar-holidays"
              label="Holidays"
              value={shown.holidays}
              pending={save.isPending}
              disabled={offline !== undefined}
              onChange={(holidays) => set({ holidays: holidays as WorkingCalendar["holidays"] })}
            >
              {selectOptions(holidayOptions)}
            </Select>
          </div>
          {/* Focus stays on a day's box, so the group's problem is said at once and describes it. */}
          <FieldSet
            data-invalid={workingDays ? true : undefined}
            aria-describedby={workingDays ? "calendar-working-days-error" : undefined}
          >
            <FieldLegend variant="label">Working days</FieldLegend>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {weekdays.map(([day, name]) => (
                <Check
                  key={day}
                  id={`calendar-day-${day}`}
                  label={name}
                  checked={days.has(day)}
                  disabled={waiting}
                  onChange={(on) => {
                    const next = new Set(days);
                    if (on) next.add(day);
                    else next.delete(day);
                    set({ working_days: [...next].sort((a, b) => a - b) });
                  }}
                />
              ))}
            </div>
            <FieldProblem id="calendar-working-days" problem={workingDays} alert />
          </FieldSet>
          <ClosedDays
            days={calendar.closed_days}
            problem={problems["calendar.closed_days"]}
            disabled={waiting}
            onChange={(closed_days) => set({ closed_days })}
          />
          {unshown && <ErrorMessage error={unshown} />}
          <DeadlinesLine
            saving={save.isPending}
            plan={preview.data}
            pending={preview.isPending}
            error={preview.error}
            onDone={() => preview.reset()}
          />
        </div>
      )}
    </Section>
  );
}

/**
 * The Organization's own closed days besides the holidays, as Jira, Zendesk, and Freshservice list
 * them: each listed by its date, as the day itself whatever the reader's zone, with Remove, and a
 * date field with Add under them; each Add and Remove saves. Kept sorted and once each.
 */
function ClosedDays({
  days,
  problem,
  disabled,
  onChange,
}: {
  days: string[];
  problem: string | undefined;
  disabled: boolean;
  onChange: (days: string[]) => void;
}) {
  const [adding, setAdding] = useState("");
  const add = () => {
    if (disabled) return;
    if (adding && !days.includes(adding)) onChange([...days, adding].sort());
    setAdding("");
  };
  return (
    <FieldSet data-invalid={problem ? true : undefined}>
      <FieldLegend variant="label">Closed days</FieldLegend>
      {days.length > 0 && (
        <ul className="flex flex-col">
          {days.map((day) => {
            const named = formatDate(day);
            return (
              <li key={day} className="flex items-center justify-between gap-2">
                <span>{named}</span>
                <Button
                  type="button"
                  variant="ghost"
                  touch
                  aria-label={`Remove ${named}`}
                  disabled={disabled}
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
        <Button type="button" variant="outline" touch disabled={!adding || disabled} onClick={add}>
          Add
        </Button>
      </div>
    </FieldSet>
  );
}

/**
 * What a calendar save leaves behind, said under the controls in a line whose room is held
 * (ST-2): after a save, the open deadlines that still count on an earlier calendar (the save's
 * dry run of `recompute-deadlines`, one per save), with Move them, asked first in a
 * `ConfirmDialog` naming how many, the one step here that changes open cases' dates
 * (docs/process-definition.md, Deadlines); once moved, how many moved. Nothing when nothing would
 * move, as Linear's settings say nothing after a save that changes nothing else (review M4).
 */
export function DeadlinesLine({
  saving = false,
  plan,
  pending,
  error,
  onDone,
}: {
  /** A part of the calendar is being saved: "Saving…" before anything else the line holds. */
  saving?: boolean;
  plan: { cases: number; moved: number } | undefined;
  pending: boolean;
  error: Error | null;
  onDone: () => void;
}) {
  const recompute = useWrite("recompute-deadlines", {
    invalidates: [keys.lists("cases"), keys.lists("assignments")],
  });
  const offline = useOfflineReason();
  const [asking, setAsking] = useState(false);
  const deadlines = (n: number) => counted(n, "open deadline", "open deadlines");
  const line = () => {
    // Visual: a screen reader hears the control's own busy state.
    if (saving) return <Sentence className="text-muted-foreground">Saving…</Sentence>;
    const done = recompute.data;
    if (done)
      return (
        <Sentence role="status">{`Moved ${deadlines(done.moved)} in ${counted(done.cases, "case")}.`}</Sentence>
      );
    if (pending)
      return <Sentence className="text-muted-foreground">Counting the open deadlines…</Sentence>;
    if (error)
      return (
        <Sentence role="alert" className="text-destructive">
          {error.message}
        </Sentence>
      );
    if (!plan || plan.moved === 0) return null;
    const moved = deadlines(plan.moved);
    return (
      <div className="flex flex-col items-start gap-1">
        <Sentence role="status">{`${moved} in ${counted(plan.cases, "case")} still count on the earlier calendar.`}</Sentence>
        <ConfirmDialog
          open={asking}
          trigger={
            <Button variant="outline" size="sm" touch aria-describedby={offline}>
              Move them
            </Button>
          }
          onOpen={() => setAsking(true)}
          title="Move the open deadlines?"
          text={`This moves ${moved} in ${counted(plan.cases, "case")} to the days they fall on in this calendar.`}
          action={`Move ${counted(plan.moved, "deadline")}`}
          destructive={false}
          pending={recompute.isPending}
          error={recompute.error}
          describedBy={offline}
          onCancel={() => {
            recompute.reset();
            setAsking(false);
          }}
          onConfirm={() =>
            recompute.mutate(
              {},
              {
                onSuccess: () => {
                  setAsking(false);
                  onDone();
                },
              },
            )
          }
        />
      </div>
    );
  };
  // A box of one held height whatever it says (re-check minor 3): one line of words, cut short
  // with the whole sentence in its title, and Move them on its own line under it, 28 px from
  // 768 px and 44 under a coarse pointer, so no column it is laid out in wraps it taller.
  return <div className="h-13 overflow-hidden text-sm pointer-coarse:h-17">{line()}</div>;
}

/** The line's words on one line, the whole sentence as its title where it is cut short. */
function Sentence({
  children,
  className,
  role,
}: {
  children: string;
  className?: string;
  role?: "status" | "alert";
}) {
  return (
    <p role={role} title={children} className={cn("w-full truncate", className)}>
      {children}
    </p>
  );
}
