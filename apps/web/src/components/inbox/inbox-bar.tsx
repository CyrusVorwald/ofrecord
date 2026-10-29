import type { CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { CheckIcon, ClockIcon } from "lucide-react";
import { useState } from "react";
import { WhenChooser } from "@/components/when-chooser";
import { useHeightAs } from "@/hooks/use-sticky-bar";
import { formatSnooze, type InboxRow, requirementOf } from "@/lib/inbox";
import { useInboxWrites } from "@/lib/inbox-writes";
import { OVER_VIEWER } from "@/lib/over-viewer";
import { replicaOf } from "@/lib/replica";

/** The Inbox's row for a case, as the store holds it from the Inbox just left; none once Done. */
function useInboxRow(caseId: string): InboxRow | undefined {
  const queryClient = useQueryClient();
  const key = `case:${caseId}`;
  const held = replicaOf(queryClient).store.collections.inbox.toArray.find(
    (h) => (h.data as InboxRow | null)?.id === key,
  )?.data as InboxRow | undefined;
  return held && !held.done ? held : undefined;
}

/**
 * A case opened from an Inbox row narrower than the split, as on a phone (wave 7, IW-8): Done and
 * Snooze as visible buttons under the header, held at the screen's top on a phone, so a person
 * clears the notice after reading it with one tap, as Linear Mobile clears from the opened item; each says so in a toast with Undo and goes
 * to the Inbox, in place of the case. Nothing shows once the row is Done or not held.
 */
export function InboxBar({
  detail,
  reading = false,
}: {
  detail: CaseDetail;
  /** A document is open, which takes a phone's page with its own bar at the top. */
  reading?: boolean;
}) {
  const row = useInboxRow(detail.case.id);
  const navigate = useNavigate();
  // The case shown is the truth of what still waits on the reader, which Done says.
  const writes = useInboxWrites({
    stillOwed: (shown) => {
      const id = requirementOf(shown);
      const asked = detail.evaluation.requirements.find((r) => r.id === id);
      return asked && detail.evaluation.waitingOnYou.includes(asked.id)
        ? `${asked.name} still waits on you`
        : undefined;
    },
  });
  const [snoozing, setSnoozing] = useState(false);
  // A document open takes a phone's screen below this bar, which holds the screen's top then, so
  // Done stays in reach over the file (review S4): the viewer starts at `--inbox-bar`.
  const held = useHeightAs<HTMLElement>("--inbox-bar");
  if (!row) return null;
  // To the Inbox itself, in place of this page, whatever the reader opened within the case since
  // (review S4).
  const back = () => void navigate({ to: "/inbox", replace: true });
  const snooze = (until: Date) => {
    writes.snooze([row], until);
    back();
  };
  return (
    <section
      ref={held}
      aria-label="Inbox"
      // On a phone it stays at the screen's top as the case scrolls, so Done is in reach when the
      // case opens at a comment far down (wave 7, D-9), as Linear Mobile keeps its item's bar.
      data-sticky-top={reading ? undefined : true}
      // Over a phone's document, which leaves it live as it makes the page behind inert.
      {...{ [OVER_VIEWER]: reading ? "" : undefined }}
      className={cn(
        "flex items-center justify-between gap-2 border-b bg-background px-4 py-1.5 md:px-8",
        reading
          ? "max-md:fixed max-md:inset-x-0 max-md:top-0 max-md:z-50"
          : "max-md:sticky max-md:top-0 max-md:z-10",
      )}
    >
      <span className="text-sm text-muted-foreground">From your Inbox</span>
      <div className="flex items-center gap-1">
        <WhenChooser
          purpose="snooze"
          open={snoozing}
          onOpenChange={setSnoozing}
          current={
            row.snoozed_until
              ? {
                  label: "Unsnooze",
                  detail: `Snoozed until ${formatSnooze(new Date(row.snoozed_until))}`,
                  run: () => writes.unsnooze([row]),
                }
              : undefined
          }
          onChoose={snooze}
          trigger={
            <Button variant="ghost" size="sm" touch>
              <ClockIcon aria-hidden />
              Snooze
            </Button>
          }
        />
        <Button
          variant="outline"
          size="sm"
          touch
          onClick={() => {
            writes.done([row]);
            back();
          }}
        >
          <CheckIcon aria-hidden />
          Done
        </Button>
      </div>
    </section>
  );
}
