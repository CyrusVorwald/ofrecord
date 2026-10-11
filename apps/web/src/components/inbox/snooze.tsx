import { Button } from "@ofrecord/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ofrecord/ui/components/dialog";
import { DropdownMenuItem, DropdownMenuShortcut } from "@ofrecord/ui/components/dropdown-menu";
import { Input } from "@ofrecord/ui/components/input";
import { Label } from "@ofrecord/ui/components/label";
import { useId, useState } from "react";
import { two } from "@/lib/format";
import { formatSnooze, latestSnooze, snoozeOptions } from "@/lib/inbox";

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
        <DropdownMenuItem key={option.id} onClick={() => onSnooze(option.until)}>
          {option.label}
          <DropdownMenuShortcut className="pl-4 tracking-normal tabular-nums">
            {formatSnooze(option.until, now)}
          </DropdownMenuShortcut>
        </DropdownMenuItem>
      ))}
      <DropdownMenuItem onClick={onCustom}>Custom…</DropdownMenuItem>
    </>
  );
}

const dayOf = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

/**
 * Snooze until a day and time the reader chooses, from tomorrow to a year on, as Linear's date
 * picker allows, 9:00 unless they say otherwise; with `presets`, Linear's choices above it, as a
 * phone, which has no pane to hold the menu, offers them.
 */
export function SnoozeDialog({
  open,
  onOpenChange,
  onSnooze,
  presets = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSnooze: (until: Date) => void;
  presets?: boolean;
}) {
  const id = useId();
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const [day, setDay] = useState(dayOf(tomorrow));
  const [time, setTime] = useState("09:00");
  const until = new Date(`${day}T${time || "09:00"}`);
  const valid = !Number.isNaN(until.getTime()) && until > now && until <= latestSnooze(now);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid) return;
            onSnooze(until);
            onOpenChange(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>Snooze until</DialogTitle>
            <DialogDescription>Any day from tomorrow to a year from now.</DialogDescription>
          </DialogHeader>
          {presets && (
            <ul aria-label="Snooze until" className="flex flex-col">
              {snoozeOptions(now).map((option) => (
                <li key={option.id}>
                  <Button
                    type="button"
                    variant="ghost"
                    touch
                    className="w-full justify-between"
                    onClick={() => {
                      onSnooze(option.until);
                      onOpenChange(false);
                    }}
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
          <div className="flex gap-3">
            <div className="flex flex-1 flex-col gap-1.5">
              <Label htmlFor={`${id}-day`}>Day</Label>
              <Input
                id={`${id}-day`}
                type="date"
                data-touch
                value={day}
                min={dayOf(tomorrow)}
                max={dayOf(latestSnooze(now))}
                onChange={(event) => setDay(event.target.value)}
              />
            </div>
            <div className="flex w-28 flex-col gap-1.5">
              <Label htmlFor={`${id}-time`}>Time</Label>
              <Input
                id={`${id}-time`}
                type="time"
                data-touch
                value={time}
                onChange={(event) => setTime(event.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="submit" touch disabled={!valid}>
              Snooze
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
