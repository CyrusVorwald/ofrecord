import { Button } from "@ofrecord/ui/components/button";
import {
  Command,
  CommandCollection,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@ofrecord/ui/components/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@ofrecord/ui/components/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@ofrecord/ui/components/popover";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { cn } from "@ofrecord/ui/lib/utils";
import { CalendarIcon, CheckIcon, ChevronLeftIcon, ClockIcon } from "lucide-react";
import {
  type KeyboardEvent,
  lazy,
  type ReactElement,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { KeyTip } from "@/components/key-tip";
import type { ActionKey } from "@/lib/actions";
import { clockWords, instantOfWall, pinnedZone, wallOf } from "@/lib/format";
import { formatSnooze, type SnoozeOption, snoozeOptions } from "@/lib/inbox";
import { latestWhen, parseWhen } from "@/lib/when";

// The calendar (react-day-picker) loads only once Pick a date… is chosen, so no page's first load
// carries it (review N13).
const loadCalendar = () => import("@ofrecord/ui/components/calendar");
const Calendar = lazy(() => loadCalendar().then((m) => ({ default: m.Calendar })));

// One way to choose when (wave 7, daily walkthrough D-3 and D-4): Snooze, Remind me and Away all
// ask it, as Linear's H and ⇧H open one command menu whose typed line sits at the top. Typing filters the presets and puts what the text
// reads as first, with when it resolves to; Enter takes the row highlighted; "Pick a date…" opens
// the calendar on a page of its own inside the same layer. Nothing is chosen until a row is.

/** What a "when" asks: its field's words and the list's name. */
export type WhenPurpose = "snooze" | "remind" | "away";

const words: Record<WhenPurpose, { title: string; field: string }> = {
  snooze: { title: "Snooze until", field: "Snooze until…" },
  remind: { title: "Remind me at", field: "Remind me at…" },
  away: { title: "Away until", field: "Away until…" },
};

/** The hint in the typed row's place while what is typed reads as no time. */
export const WHEN_HINT = "Try Friday 14:00, in 2 hours or 9am";

/** A row of the list: what it says, and what choosing it does. */
interface WhenRow {
  value: string;
  label: string;
  /** When it resolves to, at the row's end. */
  detail?: string | undefined;
  /** The typed row's hint: shown, never chosen. */
  hint?: boolean;
  icon?: "clock" | "calendar";
  until?: Date;
  run?: () => void;
}

/** The times a picked day offers, as Linear's custom reminder offers a day's hours. */
const DAY_TIMES: [number, number][] = [
  [9, 0],
  [12, 0],
  [14, 0],
  [17, 0],
];

/** Whether `option` is named by what is typed: every word typed starts a word of its label. */
const named = (label: string, typed: string) => {
  const said = typed.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const own = label.toLowerCase().split(/\s+/);
  return said.every((word) => own.some((w) => w.startsWith(word)));
};

/**
 * The rows the list shows for `typed`: the time it reads as (or the hint, while it reads as none
 * and no preset is named either), the presets it names, then Pick a date.
 */
function whenRows({
  typed,
  now,
  options,
  describe,
  current,
}: {
  typed: string;
  now: Date;
  options: readonly SnoozeOption[];
  describe: (until: Date) => string;
  current?: { label: string; detail: string; run: () => void } | undefined;
}): WhenRow[] {
  const parsed = typed.trim() ? parseWhen(typed, now) : undefined;
  const presets = options.filter((o) => named(o.label, typed));
  const lead: WhenRow[] = parsed
    ? [{ value: "typed", label: parsed.label, detail: describe(parsed.until), until: parsed.until }]
    : typed.trim() && presets.length === 0
      ? [{ value: "hint", label: WHEN_HINT, hint: true }]
      : [];
  return [
    ...lead,
    ...presets.map((o) => ({
      value: o.id,
      label: o.label,
      detail: describe(o.until),
      until: o.until,
    })),
    // What is in force comes after the presets, so Enter with nothing typed picks the first preset,
    // as the plan said and Linear's snooze menu does (review N14).
    ...(current && !typed.trim()
      ? [{ value: "current", label: current.label, detail: current.detail, run: current.run }]
      : []),
    { value: "pick", label: "Pick a date…", icon: "calendar" as const },
  ];
}

/**
 * The list itself: the field, the rows, and the date page; inside a popover, a sheet, or a
 * dialog's form (Away's Until). `days` chooses a day, not a time: Pick a date answers the day.
 */
export function WhenList({
  purpose,
  options,
  describe = (until) => formatSnooze(until),
  current,
  days = false,
  chosen,
  autoFocus = true,
  fieldId,
  typed: heldTyped,
  onTyped,
  onChoose,
  onLeave,
}: {
  purpose: WhenPurpose;
  options?: readonly SnoozeOption[] | undefined;
  describe?: ((until: Date) => string) | undefined;
  /** What is in force, offered first: Unsnooze, Remove reminder. */
  current?: { label: string; detail: string; run: () => void } | undefined;
  days?: boolean;
  /** The row chosen, marked, where the list stays shown after a choice (a dialog's field). */
  chosen?: string | undefined;
  autoFocus?: boolean;
  /** The field's id, for a label outside the list (Away's Until). */
  fieldId?: string | undefined;
  /** What is typed, held by the layer so Escape keeps it for the next open (CT-2, review N7). */
  typed?: string | undefined;
  onTyped?: ((typed: string) => void) | undefined;
  onChoose: (until: Date, row: string) => void;
  /** Escape on the list: the layer closes. */
  onLeave?: (() => void) | undefined;
}) {
  const ownId = useId();
  const id = fieldId ?? ownId;
  const [ownTyped, setOwnTyped] = useState("");
  const typed = heldTyped ?? ownTyped;
  const setTyped = onTyped ?? setOwnTyped;
  const [page, setPage] = useState<"list" | "date">("list");
  // The list keeps the height it opened with while typing narrows it, so a layer flipped above
  // its anchor keeps its field still under the caret (ST-1, ST-2; review S8).
  const list = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<number>();
  useLayoutEffect(() => {
    if (page === "list" && opened === undefined && list.current)
      setOpened(list.current.offsetHeight);
  });
  // Fetched as the chooser opens, so Pick a date… shows its calendar at once.
  useEffect(() => {
    void loadCalendar();
  }, []);
  const datePage = useRef<HTMLElement>(null);
  useEffect(() => {
    // Focus stays in the layer while the calendar arrives, so Escape still climbs (NV-2).
    if (page === "date" && !datePage.current?.contains(document.activeElement))
      datePage.current?.focus();
  }, [page]);
  const [day, setDay] = useState<Date>();
  const now = new Date();
  const rows = whenRows({
    typed,
    now,
    options: options ?? snoozeOptions(now),
    describe,
    current,
  });
  const run = (row: WhenRow) => {
    if (row.hint) return;
    if (row.value === "pick") return setPage("date");
    if (row.run) return row.run();
    if (row.until) onChoose(row.until, row.value);
  };
  // The calendar's days are the wall days of the zone times are shown in (review S6), held as the
  // calendar holds a day, a local date, and read back by its fields, never by its instant (R3-S1).
  const zone = pinnedZone();
  const wall = wallOf(now, zone);
  const calendarDay = (w: Date) => new Date(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate());
  const latest = calendarDay(latestWhen(wall));
  const today = calendarDay(wall);
  const onDay = (picked: Date, h: number, m: number) =>
    instantOfWall(
      new Date(Date.UTC(picked.getFullYear(), picked.getMonth(), picked.getDate(), h, m)),
      zone,
    );
  const pickDay = (picked: Date) => {
    if (!days) return setDay(picked);
    onChoose(onDay(picked, 12, 0), "date");
  };
  const times = day
    ? DAY_TIMES.map(([h, m]) => ({ at: onDay(day, h, m), h, m })).filter(({ at }) => at > now)
    : [];
  const back = () => {
    setPage("list");
    setDay(undefined);
    requestAnimationFrame(() => document.getElementById(fieldId ?? `${id}-field`)?.focus());
  };
  const onDateKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    // Escape climbs one page: from the date back to the list (interaction standard NV-2).
    event.preventDefault();
    event.stopPropagation();
    back();
  };
  if (page === "date")
    return (
      <section
        ref={datePage}
        tabIndex={-1}
        aria-label="Pick a date"
        className="flex flex-col outline-none"
        onKeyDown={onDateKey}
      >
        <div className="flex items-center gap-1 border-b px-1 py-1">
          <Button variant="ghost" size="sm" touch onClick={back}>
            <ChevronLeftIcon aria-hidden />
            Back
          </Button>
          <span className="text-sm font-medium">Pick a date</span>
        </div>
        <Suspense fallback={<div aria-busy="true" className="mx-auto h-72 w-64" />}>
          <Calendar
            mode="single"
            autoFocus
            selected={day}
            onSelect={(picked: Date | undefined) => picked && pickDay(picked)}
            disabled={{ before: today, after: latest }}
            startMonth={today}
            endMonth={latest}
            weekStartsOn={1}
            className="mx-auto"
          />
        </Suspense>
        {!days && (
          <div className="flex min-h-11 flex-wrap gap-1 border-t p-2">
            {day && times.length === 0 && (
              <p className="px-1 py-1.5 text-sm text-muted-foreground">
                That day has no time left. Choose another day.
              </p>
            )}
            {times.map(({ at, h, m }) => (
              <Button
                key={at.getTime()}
                variant="outline"
                size="sm"
                touch
                className="tabular-nums"
                onClick={() => onChoose(at, "date")}
              >
                {clockWords(h, m)}
              </Button>
            ))}
            {!day && (
              <p className="px-1 py-1.5 text-sm text-muted-foreground">
                Choose a day, then a time.
              </p>
            )}
          </div>
        )}
      </section>
    );
  return (
    <Command
      items={[{ value: words[purpose].title, items: rows, unfiltered: true }]}
      value={typed}
      onValueChange={setTyped}
    >
      <CommandInput
        id={fieldId ?? `${id}-field`}
        aria-label={fieldId ? undefined : words[purpose].field}
        placeholder={words[purpose].field}
        autoFocus={autoFocus}
        icon={<ClockIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
        onKeyDown={(event) => {
          if (event.key === "Escape" && onLeave) {
            event.preventDefault();
            onLeave();
          }
        }}
      />
      {/* As tall as what it lists, as Linear's menu narrows; the layer moves nothing under it. */}
      <CommandList
        ref={list}
        className="h-auto max-h-72"
        style={opened === undefined ? undefined : { minHeight: opened }}
      >
        {(group: { value: string; items: WhenRow[] }) => (
          <CommandGroup key={group.value} items={group.items} heading={group.value} quiet>
            <CommandCollection>
              {(row: WhenRow) => (
                <CommandItem
                  key={row.value}
                  value={row}
                  disabled={row.hint}
                  onClick={() => run(row)}
                  className={cn(
                    "max-md:min-h-11",
                    row.hint && "text-muted-foreground data-disabled:opacity-100",
                  )}
                >
                  {row.icon === "calendar" && (
                    <CalendarIcon aria-hidden className="text-muted-foreground" />
                  )}
                  <span className="min-w-0 truncate">{row.label}</span>
                  {row.detail && (
                    <span className="ml-auto shrink-0 pl-4 text-xs text-muted-foreground tabular-nums">
                      {row.detail}
                    </span>
                  )}
                  {chosen === row.value && (
                    <>
                      <CheckIcon aria-hidden className="shrink-0" />
                      <span className="sr-only">, chosen</span>
                    </>
                  )}
                </CommandItem>
              )}
            </CommandCollection>
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  );
}

/**
 * The When chooser as a layer (interaction standard CT-2, CT-7): a popover beside the control that
 * opened it from 768 px, a bottom sheet below; opened by a key or a menu item with no control of
 * its own, it sits beside `anchor`, the row or control the act is about. Escape closes it and
 * returns focus there.
 */
export function WhenChooser({
  open,
  onOpenChange,
  trigger,
  anchor,
  purpose,
  options,
  current,
  onChoose,
  align = "end",
  tip,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The control it opens from, which its trigger renders as. */
  trigger?: ReactElement | undefined;
  /** Without a trigger, the element it opens beside and returns focus to. */
  anchor?: (() => HTMLElement | null) | undefined;
  purpose: WhenPurpose;
  options?: readonly SnoozeOption[] | undefined;
  current?: { label: string; detail: string; run: () => void } | undefined;
  onChoose: (until: Date) => void;
  align?: "start" | "end";
  /** The trigger's tip and the key that opens it too. */
  tip?: { label: string; bound: ActionKey } | undefined;
}) {
  const phone = useIsMobile();
  const tipped = (control: ReactElement) =>
    tip ? (
      <KeyTip label={tip.label} bound={tip.bound}>
        {control}
      </KeyTip>
    ) : (
      control
    );
  // What is typed outlives the layer: Escape keeps it for the next open, a choice clears it (CT-2).
  const [typed, setTyped] = useState("");
  const close = () => onOpenChange(false);
  const chose = () => {
    setTyped("");
    close();
  };
  const list = (
    <WhenList
      purpose={purpose}
      options={options}
      typed={typed}
      onTyped={setTyped}
      current={
        current && {
          ...current,
          run: () => {
            current.run();
            chose();
          },
        }
      }
      onChoose={(until) => {
        onChoose(until);
        chose();
      }}
    />
  );
  const back = anchor ? () => anchor() ?? document.getElementById("main") ?? true : true;
  if (phone)
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        {trigger && tipped(<DialogTrigger render={trigger} />)}
        <DialogContent finalFocus={back} className="gap-0 p-0" showCloseButton={false}>
          <DialogTitle className="sr-only">{words[purpose].title}</DialogTitle>
          <DialogDescription className="sr-only">
            Type a time or choose one. {WHEN_HINT}.
          </DialogDescription>
          {list}
        </DialogContent>
      </Dialog>
    );
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {trigger && tipped(<PopoverTrigger render={trigger} />)}
      <PopoverContent
        align={align}
        {...(anchor && !trigger ? { anchor: () => anchor() } : {})}
        finalFocus={back}
        aria-label={words[purpose].title}
        className="w-80 gap-0 overflow-hidden p-0"
      >
        {list}
      </PopoverContent>
    </Popover>
  );
}
