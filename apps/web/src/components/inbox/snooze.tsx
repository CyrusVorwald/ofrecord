import { Button } from "@ofrecord/ui/components/button";
import { Calendar } from "@ofrecord/ui/components/calendar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ofrecord/ui/components/dialog";
import { DropdownMenuItem, DropdownMenuShortcut } from "@ofrecord/ui/components/dropdown-menu";
import { Field, FieldError, FieldGroup, FieldLabel } from "@ofrecord/ui/components/field";
import { Input } from "@ofrecord/ui/components/input";
import { Popover, PopoverContent, PopoverTrigger } from "@ofrecord/ui/components/popover";
import { useForm } from "@tanstack/react-form";
import { CalendarIcon } from "lucide-react";
import { useId, useState } from "react";
import {
  firstSnoozeDay,
  formatSnooze,
  latestSnooze,
  snoozeOptions,
  snoozeProblem,
  snoozeUntil,
} from "@/lib/inbox";
import { parseWhen } from "@/lib/when";

/**
 * Linear's snooze choices, each with when it ends at its right, then Custom; for a row already
 * snoozed, Unsnooze first, with until when it is snoozed. Items of a dropdown menu.
 */
export function SnoozeItems({
  snoozedUntil,
  onSnooze,
  onUnsnooze,
  onCustom,
}: {
  snoozedUntil: string | null;
  onSnooze: (until: Date) => void;
  onUnsnooze: () => void;
  onCustom: () => void;
}) {
  const now = new Date();
  return (
    <>
      {snoozedUntil && (
        <DropdownMenuItem onClick={onUnsnooze}>
          <span className="flex min-w-0 flex-col">
            Unsnooze
            <span className="text-xs text-muted-foreground">
              Snoozed until {formatSnooze(new Date(snoozedUntil), now)}
            </span>
          </span>
        </DropdownMenuItem>
      )}
      {snoozeOptions(now).map((option) => (
        <DropdownMenuItem
          key={option.id}
          onClick={() => onSnooze(option.until)}
          className="whitespace-nowrap"
        >
          {option.label}
          <DropdownMenuShortcut className="pl-4 tracking-normal whitespace-nowrap tabular-nums">
            {formatSnooze(option.until, now)}
          </DropdownMenuShortcut>
        </DropdownMenuItem>
      ))}
      <DropdownMenuItem onClick={onCustom}>Custom…</DropdownMenuItem>
    </>
  );
}

/** A day as the day control names it: "Mon 12 Oct 2026". */
const dayWords = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
});

/** What the dialog says it is for: hiding a notice until then, or a reminder about a case (IW-7). */
const purposes = {
  snooze: { title: "Snooze until", submit: "Snooze", typed: "Snooze until…" },
  remind: { title: "Remind me at", submit: "Remind me", typed: "Remind me at…" },
} as const;
type Purpose = keyof typeof purposes;

/**
 * Snooze until a day and time the reader chooses, from tomorrow to a year on, as Linear's custom
 * snooze: shadcn's calendar and a time, 9:00 unless they say otherwise. With `presets`, Linear's
 * choices above it and the calendar in a popover from the day's control, as a phone, which has no
 * pane to hold the menu, offers them. With `purpose` "remind", the same choices set a reminder about
 * a case, "Remind me at", as Linear's ⇧H offers the snooze presets (wave 7, IW-7).
 */
export function SnoozeDialog({
  open,
  onOpenChange,
  onSnooze,
  presets = false,
  purpose = "snooze",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSnooze: (until: Date) => void;
  presets?: boolean;
  purpose?: Purpose;
}) {
  const choose = (until: Date) => {
    onSnooze(until);
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        {/* Mounted while open, so each opening starts at tomorrow, 9:00. */}
        {open && <SnoozeForm presets={presets} purpose={purpose} onChoose={choose} />}
      </DialogContent>
    </Dialog>
  );
}

/** The dialog's form, on TanStack Form: the day, the time, and Snooze while they make sense. */
function SnoozeForm({
  presets,
  purpose,
  onChoose,
}: {
  presets: boolean;
  purpose: Purpose;
  onChoose: (until: Date) => void;
}) {
  const words = purposes[purpose];
  const id = useId();
  // A time typed, as Linear's command input reads "in 2 minutes" (review: typed times).
  const [typed, setTyped] = useState("");
  const [dayOpen, setDayOpen] = useState(false);
  const now = new Date();
  const typedWhen = parseWhen(typed, now);
  const shownPresets = snoozeOptions(now).filter((option) =>
    option.label.toLowerCase().includes(typed.trim().toLowerCase()),
  );
  const first = firstSnoozeDay(now);
  const latest = latestSnooze(now);
  // The time typed, while it reads as one and its line shows, is what the button sets; else the
  // day and time chosen below (the daily walkthrough, D-4). The form takes each render's options.
  const form = useForm({
    defaultValues: { day: first, time: "09:00" },
    onSubmit: ({ value }) => onChoose(typedWhen?.until ?? snoozeUntil(value.day, value.time)),
  });
  const problem = ({
    value,
    fieldApi,
  }: {
    value: string;
    fieldApi: { form: { getFieldValue: (name: "day") => Date } };
  }) => snoozeProblem(snoozeUntil(fieldApi.form.getFieldValue("day"), value), new Date());
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{words.title}</DialogTitle>
        <DialogDescription>
          Type a time, such as in 2 hours or Friday 14:00, or choose a day. Any time from now to a
          year from now.
        </DialogDescription>
      </DialogHeader>
      <Input
        aria-label={words.typed}
        placeholder={words.typed}
        value={typed}
        autoFocus
        autoComplete="off"
        data-touch
        onChange={(event) => setTyped(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          const pick = typedWhen?.until ?? (presets ? shownPresets[0]?.until : undefined);
          if (pick) onChoose(pick);
        }}
      />
      {typedWhen && (
        <Button
          type="button"
          variant="ghost"
          touch
          className="w-full justify-between"
          onClick={() => onChoose(typedWhen.until)}
        >
          {typedWhen.label}
          <span className="text-xs text-muted-foreground tabular-nums">
            {formatSnooze(typedWhen.until, now)}
          </span>
        </Button>
      )}
      {presets && shownPresets.length > 0 && (
        <ul aria-label={words.title} className="flex flex-col">
          {shownPresets.map((option) => (
            <li key={option.id}>
              <Button
                type="button"
                variant="ghost"
                touch
                className="w-full justify-between"
                onClick={() => onChoose(option.until)}
              >
                {option.label}
                <span className="text-xs text-muted-foreground tabular-nums">
                  {formatSnooze(option.until, now)}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      <FieldGroup className={presets ? "flex-row gap-3" : "gap-3"}>
        <form.Field name="day">
          {(field) => {
            const calendar = (
              <Calendar
                mode="single"
                required
                aria-labelledby={`${id}-day`}
                selected={field.state.value}
                defaultMonth={field.state.value}
                onSelect={(day: Date) => {
                  field.handleChange(day);
                  // The last one chosen wins: a day picked after typing replaces the typed time.
                  setTyped("");
                  setDayOpen(false);
                }}
                disabled={{ before: first, after: latest }}
                startMonth={first}
                endMonth={latest}
                weekStartsOn={1}
              />
            );
            return (
              <Field className={presets ? "flex-1" : undefined}>
                <FieldLabel id={`${id}-day`} htmlFor={presets ? `${id}-day-control` : undefined}>
                  Day
                </FieldLabel>
                {presets ? (
                  <Popover open={dayOpen} onOpenChange={setDayOpen}>
                    <PopoverTrigger
                      render={
                        <Button
                          id={`${id}-day-control`}
                          type="button"
                          variant="outline"
                          touch
                          className="justify-between font-normal"
                        />
                      }
                    >
                      {dayWords.format(field.state.value)}
                      <CalendarIcon aria-hidden className="text-muted-foreground" />
                    </PopoverTrigger>
                    <PopoverContent align="start" aria-label="Choose a day" className="w-auto p-0">
                      {calendar}
                    </PopoverContent>
                  </Popover>
                ) : (
                  <div className="flex justify-center rounded-lg border">{calendar}</div>
                )}
              </Field>
            );
          }}
        </form.Field>
        <form.Field
          name="time"
          validators={{ onChange: problem, onChangeListenTo: ["day"], onSubmit: problem }}
        >
          {(field) => (
            <Field
              className={presets ? "w-28" : undefined}
              data-invalid={field.state.meta.errors.length > 0 || undefined}
            >
              <FieldLabel htmlFor={`${id}-time`}>Time</FieldLabel>
              <Input
                id={`${id}-time`}
                type="time"
                data-touch
                value={field.state.value}
                onChange={(event) => {
                  field.handleChange(event.target.value);
                  setTyped("");
                }}
                onBlur={field.handleBlur}
                aria-invalid={field.state.meta.errors.length > 0 || undefined}
                aria-describedby={field.state.meta.errors.length > 0 ? `${id}-problem` : undefined}
              />
              <FieldError
                id={`${id}-problem`}
                errors={field.state.meta.errors.flatMap((message) =>
                  message ? [{ message }] : [],
                )}
              />
            </Field>
          )}
        </form.Field>
      </FieldGroup>
      <DialogFooter>
        <form.Subscribe selector={(state) => state.canSubmit}>
          {(canSubmit) => (
            <Button type="submit" touch disabled={!canSubmit}>
              {words.submit}
            </Button>
          )}
        </form.Subscribe>
      </DialogFooter>
    </form>
  );
}
