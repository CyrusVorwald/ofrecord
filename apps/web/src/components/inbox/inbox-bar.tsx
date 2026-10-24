import type { CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { CheckIcon, ClockIcon } from "lucide-react";
import { useState } from "react";
import { type InboxRow, requirementOf } from "@/lib/inbox";
import { useInboxWrites } from "@/lib/inbox-writes";
import { replicaOf } from "@/lib/replica";
import { SnoozeDialog, SnoozeItems } from "./snooze";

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
  const [custom, setCustom] = useState(false);
  // A document open takes a phone's page, its own bar at the top; this bar stays in the flow then.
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
      aria-label="Inbox"
      // On a phone it stays at the screen's top as the case scrolls, so Done is in reach when the
      // case opens at a comment far down (wave 7, D-9), as Linear Mobile keeps its item's bar.
      data-sticky-top={reading ? undefined : true}
      className={cn(
        "flex items-center justify-between gap-2 border-b bg-background px-4 py-1.5 md:px-8",
        !reading && "max-md:sticky max-md:top-0 max-md:z-10",
      )}
    >
      <span className="text-sm text-muted-foreground">From your Inbox</span>
      <div className="flex items-center gap-1">
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="sm" touch />}>
            <ClockIcon aria-hidden />
            Snooze
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto min-w-60">
            <DropdownMenuGroup>
              <SnoozeItems
                snoozedUntil={row.snoozed_until}
                onSnooze={snooze}
                onUnsnooze={() => writes.unsnooze([row])}
                onCustom={() => setCustom(true)}
              />
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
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
      <SnoozeDialog open={custom} onOpenChange={setCustom} onSnooze={snooze} />
    </section>
  );
}
