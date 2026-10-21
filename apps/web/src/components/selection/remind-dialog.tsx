import { Button } from "@ofrecord/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ofrecord/ui/components/dialog";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { type UseQueryResult, useQueries, useQueryClient } from "@tanstack/react-query";
import { CheckIcon } from "lucide-react";
import { useState } from "react";
import { OFFLINE_REASON } from "@/components/command-button";
import { ApiError } from "@/lib/api";
import { sendEach } from "@/lib/bulk";
import { casePreviewOptions, type Preview } from "@/lib/case";
import { commandInput } from "@/lib/command";
import { useOnline } from "@/lib/online";

/** One reminder to send: the case, its number and title, and the requirement whose people it reminds. */
export interface RemindItem {
  id: string;
  projectId: string;
  caseId: string;
  caseNumber: number;
  title: string;
  requirementId: string;
  requirementName: string;
}

/** Where a reminder stands: its dry run asked, shown, or refused; then sent, done, or refused. */
type Status =
  | { state: "asking" }
  | { state: "shown"; confirmation: string }
  | { state: "refused"; message: string }
  | { state: "sending" }
  | { state: "done" }
  | { state: "failed"; message: string };

const statusOf = (query: UseQueryResult<Preview> | undefined): Status => {
  if (query?.data) return { state: "shown", confirmation: query.data.confirmation };
  const error = query?.error;
  if (error instanceof ApiError && error.refusal)
    return { state: "refused", message: error.message };
  if (error) return { state: "refused", message: error instanceof Error ? error.message : "" };
  return { state: "asking" };
};

/**
 * Remind, Ramp's, as OfRecord records it (wave 7, CL-3): one dialog that lists, per case, the
 * server's dry run of the `remind` it would send, which names whom it reminds, or why it will not,
 * asked three at a time, then sends one command per requirement, three at a time, each with its own key, each case saying where
 * it stands: sending, done, or refused with the server's sentence. Nothing is optimistic, and since
 * a notice once sent cannot be unsent there is no Undo; the dialog says so before it sends.
 */
export function RemindDialog({
  items,
  open,
  onOpenChange,
}: {
  items: RemindItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-svh flex-col gap-4 sm:max-w-xl">
        {open && <Panel items={items} onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

const bodyOf = (item: RemindItem) => ({ requirement_id: item.requirementId });

/** How many dry runs are asked at once, each taking its case's lock, as the sends are. */
const PREVIEWS_AT_ONCE = 3;

function Panel({ items, onClose }: { items: RemindItem[]; onClose: () => void }) {
  const queryClient = useQueryClient();
  const online = useOnline();
  const options = items.map((item) =>
    casePreviewOptions(
      "remind",
      commandInput<"remind">(bodyOf(item), { projectId: item.projectId, caseId: item.caseId }),
    ),
  );
  // Each answer lets the next be asked, so never more than a few are on their way.
  const answered = options.filter((o) => {
    const status = queryClient.getQueryState(o.queryKey)?.status;
    return status === "success" || status === "error";
  }).length;
  const previews = useQueries({
    queries: options.map((o, i) => ({ ...o, enabled: i < answered + PREVIEWS_AT_ONCE })),
  });
  const cases = new Set(items.map((item) => item.caseId)).size;
  const [sent, setSent] = useState<Map<string, Status> | null>(null);
  const statuses = items.map((item, i) => sent?.get(item.id) ?? statusOf(previews[i]));
  const sendable = items.filter((_, i) => statuses[i]?.state === "shown");
  const reason = whyWaiting(online, statuses, sendable.length);
  const send = async () => {
    const next = new Map(items.map((item, i) => [item.id, statuses[i] as Status]));
    for (const item of sendable) next.set(item.id, { state: "sending" });
    setSent(new Map(next));
    const answers = await sendEach(queryClient, sendable, "remind", (item) =>
      commandInput<"remind">(bodyOf(item), { projectId: item.projectId, caseId: item.caseId }),
    );
    for (const answer of answers)
      next.set(
        answer.row.id,
        answer.ok
          ? { state: "done" }
          : {
              state: "failed",
              message: answer.error instanceof Error ? answer.error.message : "It was not sent.",
            },
      );
    setSent(new Map(next));
  };
  const done = sent !== null && statuses.every((s) => s.state !== "sending");
  const reminded = statuses.filter((s) => s.state === "done").length;
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {items.length === 1
            ? `Remind about ${items[0]?.requirementName}`
            : `Remind people on ${cases} ${cases === 1 ? "case" : "cases"}`}
        </DialogTitle>
        <DialogDescription>
          Each person is sent a notice now. A notice cannot be unsent, so there is no undo.
        </DialogDescription>
      </DialogHeader>
      <ul className="flex min-h-0 flex-col gap-3 overflow-y-auto" aria-label="Reminders">
        {items.map((item, i) => (
          <li key={item.id} className="flex flex-col gap-0.5 text-sm">
            <p>
              <span className="text-muted-foreground tabular-nums">Case {item.caseNumber}</span>{" "}
              <span className="font-medium">{item.title}</span>
              <span className="text-muted-foreground"> · {item.requirementName}</span>
            </p>
            <StatusLine status={statuses[i] as Status} />
          </li>
        ))}
      </ul>
      {done && (
        <p role="status" className="text-sm">
          Reminded about {reminded} of {items.length}{" "}
          {items.length === 1 ? "requirement" : "requirements"}.
        </p>
      )}
      <Footer
        done={done}
        sending={sent !== null}
        reason={reason}
        onSend={() => void send()}
        onClose={onClose}
      />
    </>
  );
}

/** Why Remind waits: offline, a confirmation still asked for, or none of the cases may be reminded. */
function whyWaiting(online: boolean, statuses: Status[], sendable: number): string | undefined {
  if (!online) return OFFLINE_REASON;
  if (statuses.some((s) => s.state === "asking")) return "Waiting for each case's confirmation.";
  return sendable === 0 ? "None of these can be reminded now." : undefined;
}

/** Done once every reminder has answered; else Cancel and Remind, with why Remind waits. */
function Footer({
  done,
  sending,
  reason,
  onSend,
  onClose,
}: {
  done: boolean;
  sending: boolean;
  reason: string | undefined;
  onSend: () => void;
  onClose: () => void;
}) {
  if (done)
    return (
      <DialogFooter>
        <Button onClick={onClose}>Done</Button>
      </DialogFooter>
    );
  return (
    <>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          disabled={reason !== undefined || sending}
          focusableWhenDisabled
          aria-describedby={reason ? "remind-why" : undefined}
          onClick={onSend}
        >
          {sending ? "Sending" : "Remind"}
        </Button>
      </DialogFooter>
      {reason && (
        <p id="remind-why" className="text-sm text-muted-foreground">
          {reason}
        </p>
      )}
    </>
  );
}

/** What one case's reminder says: its confirmation, why not, or how it went. */
function StatusLine({ status }: { status: Status }) {
  switch (status.state) {
    case "asking":
      return (
        <p className="flex items-center gap-2 text-muted-foreground">
          <Spinner aria-hidden /> Reading whom it reminds
        </p>
      );
    case "shown":
      return <p className="text-muted-foreground">{status.confirmation}</p>;
    case "sending":
      return (
        <p className="flex items-center gap-2 text-muted-foreground">
          <Spinner aria-hidden /> Sending
        </p>
      );
    case "done":
      return (
        <p className="flex items-center gap-2">
          <CheckIcon aria-hidden className="size-4 text-success" /> Reminded
        </p>
      );
    default:
      return <p className="text-destructive">{status.message}</p>;
  }
}
