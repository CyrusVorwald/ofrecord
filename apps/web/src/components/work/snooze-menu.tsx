import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { Popover, PopoverContent } from "@ofrecord/ui/components/popover";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { Tip } from "@ofrecord/ui/components/tip";
import { AlarmClockIcon } from "lucide-react";
import { type FormEvent, type RefObject, useId, useRef, useState } from "react";
import { OFFLINE_REASON } from "@/components/command-button";
import { TextField } from "@/components/fields";
import { type Action, bind } from "@/lib/actions";
import { useOnline } from "@/lib/online";
import { usePendingIndicator } from "@/lib/pending";
import { dayOf, firstPickable, formatSnoozeTime, pickedTime, snoozePresets } from "@/lib/snooze";

/** The keys that snooze and unsnooze: h on My work's current row, Shift with H on a snoozed one. */
export const snoozeKeys = { snooze: bind("h"), unsnooze: bind("H", { shift: true }) } as const;

/**
 * Snoozing as the row's action: h, or its item in the row's menu, opens the row's snooze menu
 * (`open`), whose control is `element`. An overdue row's menu says why it stays.
 */
export const snoozeAction = (element: () => HTMLElement | null, open: () => void): Action => ({
  id: "snooze",
  label: "Snooze",
  key: snoozeKeys.snooze,
  scope: "row",
  rank: 1,
  kind: "focus",
  element,
  run: open,
});

/**
 * A row's snooze control: a 24 px clock (44 px on a phone) whose menu offers in an hour, later
 * today, tomorrow, and next week, each with the time it ends by the reader's clock, and Pick a
 * date, which opens a day and a time beside it; a choice sends at once. h opens it on the list's current row
 * (`open`). An overdue row says why it cannot be snoozed instead (principle 2).
 */
export function SnoozeMenu({
  id,
  open,
  onOpenChange,
  overdue,
  pending,
  tabIndex,
  onSnooze,
}: {
  id: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  overdue: boolean;
  pending: boolean;
  tabIndex?: number;
  onSnooze: (at: Date) => void;
}) {
  const online = useOnline();
  const spinner = usePendingIndicator(pending);
  const anchor = useRef<HTMLButtonElement>(null);
  const [picking, setPicking] = useState(false);
  const now = new Date();
  return (
    <>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <Tip label="Snooze" shortcut={snoozeKeys.snooze.display}>
          <DropdownMenuTrigger
            render={
              <Button
                ref={anchor}
                id={id}
                variant="ghost"
                size="icon-xs"
                touch
                tabIndex={tabIndex}
                aria-label="Snooze"
                aria-keyshortcuts={snoozeKeys.snooze.aria}
                aria-busy={pending || undefined}
                className="text-muted-foreground"
              />
            }
          >
            {spinner ? <Spinner aria-hidden /> : <AlarmClockIcon aria-hidden />}
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent align="end" className="min-w-60">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Snooze until</DropdownMenuLabel>
            {overdue ? (
              <DropdownMenuItem disabled className="text-pretty">
                This is overdue, so it stays in your work.
              </DropdownMenuItem>
            ) : (
              <>
                {snoozePresets(now).map((preset) => (
                  <DropdownMenuItem
                    key={preset.id}
                    disabled={!online || pending}
                    onClick={() => onSnooze(preset.at)}
                    className="max-md:min-h-11"
                  >
                    {preset.label}
                    <span className="ml-auto pl-4 text-xs text-muted-foreground tabular-nums">
                      {/* The label says the day; the hint says the time, and a day of its own. */}
                      {formatSnoozeTime(preset.at, now).replace(/^(today|tomorrow), /, "")}
                    </span>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={!online || pending}
                  onClick={() => setPicking(true)}
                  className="max-md:min-h-11"
                >
                  Pick a date
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuGroup>
          {!online && !overdue && (
            <p className="px-1.5 py-1 text-xs text-pretty text-muted-foreground">
              {OFFLINE_REASON}
            </p>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <PickWhen
        anchor={anchor}
        open={picking}
        onOpenChange={setPicking}
        onPick={(at) => {
          setPicking(false);
          onSnooze(at);
        }}
      />
    </>
  );
}

/**
 * Pick a date: a day and a time to snooze until, typed or chosen, beside `anchor` (a row's clock,
 * or the bar's Snooze for the rows selected), as Linear's
 * Remind me takes a time typed. It starts on tomorrow at 09:00 by the reader's clock; a time gone
 * is refused in the field, and nothing is sent.
 */
export function PickWhen({
  anchor,
  open,
  onOpenChange,
  onPick,
}: {
  anchor: RefObject<HTMLElement | null> | (() => HTMLElement | null);
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (at: Date) => void;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverContent anchor={anchor} align="end" aria-label="Pick a date" className="w-64">
        {open && <PickForm onPick={onPick} />}
      </PopoverContent>
    </Popover>
  );
}

function PickForm({ onPick }: { onPick: (at: Date) => void }) {
  const id = useId();
  const [now] = useState(() => new Date());
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const at = pickedTime(String(form.get("day") ?? ""), String(form.get("time") ?? ""));
    if (at && at.getTime() > Date.now()) onPick(at);
    else setProblem("Choose a time still to come.");
  };
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3">
      <TextField
        id={`${id}-day`}
        name="day"
        label="Snooze until"
        type="date"
        min={dayOf(now)}
        defaultValue={firstPickable(now)}
        problem={problem}
        autoFocus
      />
      <TextField
        id={`${id}-time`}
        name="time"
        label="At"
        type="time"
        defaultValue="09:00"
        description="By your clock."
        problem={undefined}
      />
      <Button type="submit" size="sm" touch className="self-start">
        Snooze
      </Button>
    </form>
  );
}
