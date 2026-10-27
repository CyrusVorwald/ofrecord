import { Button } from "@ofrecord/ui/components/button";
import { Tip } from "@ofrecord/ui/components/tip";
import { CalendarClockIcon, XIcon } from "lucide-react";
import { WhenChooser } from "@/components/when-chooser";
import { inGroup, useActions } from "@/lib/actions";
import {
  type CaseRef,
  REMIND_KEY,
  reminderWords,
  useReminderOf,
  useRemindMe,
} from "@/lib/reminders";
import { CASE_ACTIONS } from "./case-actions";

/**
 * "Remind me" on the case page (wave 7, IW-7), as Linear's ⇧H on an issue: ⇧H, the palette, or the
 * case's menu opens the When chooser as "Remind me at…" beside the case's menu (daily walkthrough
 * D-4); once set, a quiet chip in the header says
 * when, and its cross removes it. At that time the reminder lands in the reader's Inbox.
 */
export function RemindMe({
  where,
  open,
  onOpenChange,
}: {
  where: CaseRef;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const at = useReminderOf(where.caseId);
  const remind = useRemindMe();
  useActions(
    inGroup("Reminder", [
      {
        id: "remind-me",
        label: at ? "Change reminder…" : "Remind me…",
        key: REMIND_KEY,
        kind: "focus",
        opens: true,
        keywords: ["reminder", "remind", "later"],
        run: () => onOpenChange(true),
      },
    ]),
  );
  return (
    <>
      {at && (
        <span className="flex shrink-0 items-center gap-0.5 rounded-full border pr-0.5 pl-2 text-xs text-muted-foreground">
          <CalendarClockIcon aria-hidden className="size-3.5" />
          <span className="tabular-nums">
            <span className="sr-only">Reminder </span>
            {reminderWords(at)}
          </span>
          <Tip label="Remove reminder">
            <Button
              variant="ghost"
              size="icon-xs"
              touch
              aria-label="Remove reminder"
              className="rounded-full"
              onClick={() => remind.cancel(where)}
            >
              <XIcon aria-hidden />
            </Button>
          </Tip>
        </span>
      )}
      <WhenChooser
        purpose="remind"
        open={open}
        onOpenChange={onOpenChange}
        // Opened by ⇧H, the palette or the case's menu, it sits by the case's "…" control.
        anchor={() => document.getElementById(CASE_ACTIONS)}
        current={
          at
            ? {
                label: "Remove reminder",
                detail: reminderWords(at),
                run: () => remind.cancel(where),
              }
            : undefined
        }
        onChoose={(until) => remind.set(where, until)}
      />
    </>
  );
}
