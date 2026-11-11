import { Button } from "@ofrecord/ui/components/button";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { type UseQueryResult, useQueries, useQueryClient } from "@tanstack/react-query";
import { CheckIcon } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { DialogForm, FormDialog, LayerFooter } from "@/components/form-dialog";
import { sendEach } from "@/lib/bulk";
import { casePreviewOptions, type Preview } from "@/lib/case";
import { commandInput } from "@/lib/command";
import { counted, grouped } from "@/lib/format";

/** One reminder to send: the case, its number and title, and the step whose people it reminds. */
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
  if (!error) return { state: "asking" };
  return {
    state: "refused",
    message: (error instanceof Error && error.message) || "Whom it reminds could not be read.",
  };
};

/**
 * Remind, Ramp's, as OfRecord records it (wave 7, CL-3): one dialog that lists, per case, the
 * server's dry run of the `remind` it would send, which names whom it reminds, or why it will not,
 * asked three at a time while it is open, then sends one command per step, three at a time, each
 * with its own key, each case saying where it stands: sending, done, or refused with the server's
 * sentence. Nothing is optimistic, and since a notice once sent cannot be unsent there is no Undo;
 * the dialog says so before it sends. It is a `FormDialog`, so its list stays while it closes and
 * focus returns to what opened it; Escape keeps how the sends went, and Cancel or Done clears it.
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
  // The callers clear the items as it closes: the last ones asked for stay shown while it does.
  const [shown, setShown] = useState(items);
  if (items.length > 0 && items !== shown) setShown(items);
  const cases = new Set(shown.map((item) => item.caseId)).size;
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={
        shown.length === 1
          ? `Remind about ${shown[0]?.requirementName}`
          : `Remind people on ${counted(cases, "case")}`
      }
      description="Each person is sent a notice now. A notice cannot be unsent, so there is no undo."
    >
      <Panel
        key={shown.map((item) => item.id).join(" ")}
        items={shown}
        open={open}
        onClose={() => onOpenChange(false)}
      />
    </FormDialog>
  );
}

const bodyOf = (item: RemindItem) => ({ requirement_id: item.requirementId });

/** How many dry runs, and then reminders, are sent at once, each taking its case's lock. */
const REMIND_AT_ONCE = 3;

function Panel({
  items,
  open,
  onClose,
}: {
  items: RemindItem[];
  open: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const options = items.map((item) =>
    casePreviewOptions(
      "remind",
      commandInput("remind", bodyOf(item), { projectId: item.projectId, caseId: item.caseId }),
    ),
  );
  const [sent, setSent] = useState<Map<string, Status> | null>(null);
  // Each answer lets the next be asked, so never more than a few are on their way; none while
  // it is closed, nor once sent, when a case's answer drops its dry run (`sendCommand`).
  const answered = options.filter((o) => {
    const status = queryClient.getQueryState(o.queryKey)?.status;
    return status === "success" || status === "error";
  }).length;
  const previews = useQueries({
    queries: options.map((o, i) => ({
      ...o,
      enabled: open && sent === null && i < answered + REMIND_AT_ONCE,
    })),
  });
  const why = useId();
  const result = useId();
  // Opened again after its results were shown (closed by Escape), it starts from the form.
  const finished = useRef(false);
  useEffect(() => {
    if (open && finished.current) {
      finished.current = false;
      setSent(null);
    }
  }, [open]);
  const statuses = items.map((item, i) => sent?.get(item.id) ?? statusOf(previews[i]));
  const sendable = items.filter((_, i) => statuses[i]?.state === "shown");
  const reason = whyWaiting(statuses, sendable.length);
  const send = async () => {
    if (reason) return;
    const next = new Map(items.map((item, i) => [item.id, statuses[i] as Status]));
    for (const item of sendable) next.set(item.id, { state: "sending" });
    setSent(new Map(next));
    const answers = await sendEach(
      queryClient,
      sendable,
      "remind",
      (item) =>
        commandInput("remind", bodyOf(item), { projectId: item.projectId, caseId: item.caseId }),
      REMIND_AT_ONCE,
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
  const sending = statuses.some((s) => s.state === "sending");
  const done = sent !== null && !sending;
  useLayoutEffect(() => {
    finished.current = done;
  });
  const reminded = statuses.filter((s) => s.state === "done").length;
  const list = (
    <>
      <ul className="flex min-h-0 flex-col gap-3" aria-label="Reminders">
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
        <p id={result} className="text-sm">
          Reminded about {grouped(reminded)} of {counted(items.length, "step")}.
        </p>
      )}
    </>
  );
  if (done)
    return (
      <div className="flex flex-col gap-4">
        {list}
        <LayerFooter>
          <Button
            touch
            // The result's one act, which says it, replaces Remind and takes focus (KB-4).
            autoFocus
            aria-describedby={result}
            onClick={() => {
              onClose();
              setSent(null);
            }}
          >
            Done
          </Button>
        </LayerFooter>
      </div>
    );
  return (
    <DialogForm
      form={{ handleSubmit: send, reset: () => setSent(null) }}
      label="Remind"
      act="Remind"
      pending={sending}
      actProps={{
        disabled: reason !== undefined,
        "aria-describedby": reason ? why : undefined,
      }}
    >
      {list}
      {reason && (
        <p id={why} className="text-sm text-muted-foreground">
          {reason}
        </p>
      )}
    </DialogForm>
  );
}

/** Why Remind waits: a confirmation still asked for, or none of the cases may be reminded. */
function whyWaiting(statuses: Status[], sendable: number): string | undefined {
  if (statuses.some((s) => s.state === "asking")) return "Waiting for each case's confirmation.";
  return sendable === 0 ? "None of these can be reminded now." : undefined;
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
