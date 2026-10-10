import type { CaseDetail } from "@ofrecord/schemas";
import { Alert, AlertDescription, AlertTitle } from "@ofrecord/ui/components/alert";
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
import { cn } from "@ofrecord/ui/lib/utils";
import { type UseQueryResult, useQueries, useQueryClient } from "@tanstack/react-query";
import { CheckIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Unattended } from "@/components/case/route-command";
import { OFFLINE_REASON } from "@/components/command-button";
import { TextareaField } from "@/components/fields";
import { RadioChoice } from "@/components/radio-choice";
import { ApiError } from "@/lib/api";
import { type DecideItem, type DecideStatus, sendDecisions } from "@/lib/bulk";
import {
  type BulkRow,
  commonOutcomes,
  decidedSentence,
  type Judged,
  judge,
  needsReason,
} from "@/lib/bulk-decide";
import { caseOptions, casePreviewOptions, type Preview } from "@/lib/case";
import type { Body } from "@/lib/command";
import { useOnline } from "@/lib/online";
import { replicaOf } from "@/lib/replica";
import { useActorNames } from "@/lib/tables";

/** How long the reason rests before the confirmations are asked for again with it. */
const REASON_REST_MS = 400;

/** `value`, once it has not changed for `ms`. */
function useRested<T>(value: T, ms: number): T {
  const [rested, setRested] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setRested(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return rested;
}

/** The body each row's decision sends: its requirement, the Outcome, and the reason, if any. */
const bodyOf = (row: BulkRow, outcome: string, reason: string): Body<"decide"> => ({
  requirement_id: row.requirementId ?? "",
  outcome,
  ...(reason.trim() ? { rationale: reason } : {}),
});

/** Where a row's confirmation stands: asked for, shown, refused, or not to be asked yet. */
type Confirmation =
  | { state: "idle" | "asking" }
  | { state: "shown"; preview: Preview }
  | { state: "refused"; message: string }
  | { state: "failed"; retry: () => void };

function confirmationOf(query: UseQueryResult<Preview> | undefined, asked: boolean): Confirmation {
  if (!(asked && query)) return { state: "idle" };
  if (query.data) return { state: "shown", preview: query.data };
  const { error } = query;
  if (error instanceof ApiError && error.refusal)
    return { state: "refused", message: error.message };
  if (query.isError) return { state: "failed", retry: () => void query.refetch() };
  return { state: "asking" };
}

/**
 * Deciding on many cases at once, as the owner chose (DECISIONS.md): one panel, one Outcome and
 * one reason, and N separate decisions. Each case shows its title, its lead fact, and the server's
 * confirmation of exactly the decision it will send, with what it changes and any warning, so
 * nothing is sent until every confirmation is shown (tier 4). Confirm sends one `decide` per case,
 * three at a time, each with its own key and the version the store holds, and shows each case's
 * answer as it comes: sending, done once the store has it, or refused with the server's sentence,
 * a conflict with what changed. Nothing is optimistic and nothing is undone (product principle 4).
 * Rows the panel cannot decide on are left out with why. `onClosed` hears the rows that still need
 * a look: left out, refused, or never sent.
 */
export function BulkDecide({
  rows,
  open,
  onOpenChange,
  onClosed,
}: {
  rows: BulkRow[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed: (left: string[]) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-svh flex-col gap-4 sm:max-w-2xl">
        {open && (
          <Panel
            rows={rows}
            onClose={(left) => {
              onOpenChange(false);
              onClosed(left);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The rows as their cases read: which the panel decides on, which it leaves out and why, and the Outcomes they share. */
function useJudged(rows: BulkRow[]) {
  const nameOf = useActorNames();
  const details = useQueries({
    queries: rows.map((row) => ({
      ...caseOptions(row.projectId, row.caseId),
      enabled: row.requirementId !== undefined && !row.onBehalfOf,
    })),
  });
  const judged = rows.map((row, index) => judge(row, details[index]?.data, nameOf));
  const known = judged.filter((j): j is Judged => j !== undefined);
  return {
    detailOf: (row: BulkRow) => details[rows.indexOf(row)]?.data,
    reading: known.length < judged.length,
    known,
    included: rows.filter((_, index) => judged[index]?.ok),
    left: rows.flatMap((row, index) => {
      const j = judged[index];
      return j && !j.ok ? [{ row, reason: j.reason }] : [];
    }),
    outcomes: commonOutcomes(known),
  };
}

/**
 * Each included row's confirmation of exactly the body it would send, asked for once `asked` says
 * so, for the reason as it rested; `rows` that are shown, and those still waiting for theirs.
 */
function useConfirmations(
  included: BulkRow[],
  body: (row: BulkRow) => Body<"decide">,
  asked: boolean,
) {
  const online = useOnline();
  const previews = useQueries({
    queries: included.map((row) => ({
      ...casePreviewOptions("decide", {
        project_id: row.projectId,
        case_id: row.caseId,
        ...body(row),
      }),
      enabled: asked && online,
    })),
  });
  const confirmations = new Map(
    included.map((row, index) => [row.id, confirmationOf(previews[index], asked)]),
  );
  const stateOf = (row: BulkRow) => confirmations.get(row.id)?.state;
  return {
    of: (row: BulkRow): Confirmation => confirmations.get(row.id) ?? { state: "idle" },
    shown: included.filter((row) => stateOf(row) === "shown"),
    waiting: included.filter((row) => stateOf(row) !== "shown" && stateOf(row) !== "refused"),
  };
}

/** The decisions sent, each where it stands, and what the panel says once all have answered. */
function useSending() {
  const queryClient = useQueryClient();
  const [statuses, setStatuses] = useState<ReadonlyMap<string, DecideStatus>>(new Map());
  const [summary, setSummary] = useState<string | undefined>(undefined);
  const send = async (
    outcome: string,
    items: (Omit<DecideItem, "expectedVersion"> & { version: number | undefined })[],
  ) => {
    const { store } = replicaOf(queryClient);
    // The version the store holds now, the case as the reader last saw it.
    const versioned = items.map(({ version, ...item }) => {
      const held = store.get("case_detail", item.caseId)?.data as CaseDetail | null | undefined;
      return { ...item, expectedVersion: held?.case.version ?? version };
    });
    const final = await sendDecisions(queryClient, versioned, (row, status) =>
      setStatuses((was) => new Map(was).set(row, status)),
    );
    setSummary(decidedSentence(outcome, [...final.values()]));
  };
  return {
    statuses,
    summary,
    sending: statuses.size > 0 && summary === undefined,
    sent: summary !== undefined,
    send,
  };
}

function Panel({ rows, onClose }: { rows: BulkRow[]; onClose: (left: string[]) => void }) {
  const id = useId();
  const online = useOnline();
  const { detailOf, reading, known, included, left, outcomes } = useJudged(rows);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const outcome = chosen ?? outcomes[0]?.name;
  const [reason, setReason] = useState("");
  const rested = useRested(reason, REASON_REST_MS);
  const reasonNeeded = outcome !== undefined && needsReason(known, outcome);
  const sending = useSending();
  const idle = !(sending.sending || sending.sent);
  // Asked for once an Outcome is chosen and, where it needs one, a reason given.
  const asked = idle && outcome !== undefined && (!reasonNeeded || rested.trim() !== "");
  const confirmations = useConfirmations(
    included,
    (row) => bodyOf(row, outcome ?? "", rested),
    asked,
  );
  const { shown, waiting } = confirmations;
  // Every confirmation in hand for exactly the reason typed: nothing goes before (tier 4).
  const ready = online && !reading && shown.length > 0 && waiting.length === 0 && rested === reason;
  const confirm = () => {
    if (!ready || outcome === undefined) return;
    void sending.send(
      outcome,
      shown.map((row) => ({
        id: row.id,
        projectId: row.projectId,
        caseId: row.caseId,
        body: bodyOf(row, outcome, reason),
        version: detailOf(row)?.case.version,
      })),
    );
  };
  const needingALook = () =>
    rows.filter((row) => sending.statuses.get(row.id)?.state !== "done").map((row) => row.id);
  const why = whyWaiting({
    online,
    reading,
    outcome,
    outcomes,
    reasonNeeded,
    reason,
    rested,
    waiting,
  });
  const count = `${shown.length} ${shown.length === 1 ? "case" : "cases"}`;
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          Decide on {rows.length} {rows.length === 1 ? "case" : "cases"}
        </DialogTitle>
        <DialogDescription>
          Each case gets its own decision under your name, sent once its confirmation is shown.
        </DialogDescription>
      </DialogHeader>
      <div className="-mx-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4">
        {outcomes.length > 0 && (
          <DecisionFields
            id={id}
            outcomes={outcomes.map((o) => o.name)}
            outcome={outcome}
            onOutcome={setChosen}
            reason={reason}
            onReason={setReason}
            reasonNeeded={reasonNeeded}
            disabled={!idle}
          />
        )}
        <section aria-label="Cases to decide on">
          <ul className="flex flex-col divide-y rounded-lg border empty:hidden">
            {included.map((row) => (
              <CaseLine
                key={row.id}
                row={{ ...row, fact: row.fact ?? detailOf(row)?.facts[0] }}
                confirmation={confirmations.of(row)}
                status={sending.statuses.get(row.id)}
              />
            ))}
          </ul>
        </section>
        <LeftOut id={`${id}-left`} left={left} />
      </div>
      <PanelFooter
        {...footerOf(sending, ready, why)}
        label={`${outcome ?? "Decide"} ${count}`}
        onConfirm={confirm}
        onCancel={() => onClose(rows.map((r) => r.id))}
        onDone={() => onClose(needingALook())}
      />
    </>
  );
}

/** The footer's line and where the confirm stands, from the sending and whether it may go. */
const footerOf = (
  sending: { summary: string | undefined; sending: boolean; sent: boolean },
  ready: boolean,
  why: string,
) => ({
  line: sending.summary ?? (sending.sending ? "Sending" : why),
  state: sending.sent
    ? ("sent" as const)
    : sending.sending
      ? ("sending" as const)
      : ready
        ? ("ready" as const)
        : ("waiting" as const),
});

/**
 * The panel's line, which a screen reader hears as it changes, and its buttons: Cancel and the
 * confirm, which waits until it may be pressed and says Sending as it sends; once sent, Done.
 */
function PanelFooter({
  line,
  state,
  label,
  onConfirm,
  onCancel,
  onDone,
}: {
  line: string;
  state: "waiting" | "ready" | "sending" | "sent";
  label: string;
  onConfirm: () => void;
  onCancel: () => void;
  onDone: () => void;
}) {
  const sending = state === "sending";
  return (
    <DialogFooter className="sm:items-center">
      <p role="status" className="text-sm text-pretty text-muted-foreground sm:mr-auto">
        {line}
      </p>
      {state === "sent" ? (
        <Button touch onClick={onDone}>
          Done
        </Button>
      ) : (
        <>
          <Button variant="outline" touch disabled={sending} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant="brand"
            touch
            disabled={state !== "ready"}
            aria-busy={sending || undefined}
            onClick={onConfirm}
          >
            {sending ? "Sending" : label}
          </Button>
        </>
      )}
    </DialogFooter>
  );
}

/** The one Outcome for every case, as a row of choices, and the one reason. */
function DecisionFields({
  id,
  outcomes,
  outcome,
  onOutcome,
  reason,
  onReason,
  reasonNeeded,
  disabled,
}: {
  id: string;
  outcomes: string[];
  outcome: string | undefined;
  onOutcome: (outcome: string) => void;
  reason: string;
  onReason: (reason: string) => void;
  reasonNeeded: boolean;
  disabled: boolean;
}) {
  return (
    <>
      <fieldset className="flex flex-col" disabled={disabled}>
        <legend className="mb-2 text-sm font-medium">Outcome</legend>
        <div className="flex flex-wrap gap-x-6 gap-y-1 *:w-auto">
          {outcomes.map((name) => (
            <RadioChoice
              key={name}
              id={`${id}-outcome-${name}`}
              name={`${id}-outcome`}
              label={name}
              checked={outcome === name}
              onChange={() => onOutcome(name)}
            />
          ))}
        </div>
      </fieldset>
      <TextareaField
        id={`${id}-reason`}
        label="Reason"
        description={
          reasonNeeded
            ? `Needed for ${outcome}. The same reason goes on every case.`
            : "Optional. The same reason goes on every case."
        }
        problem={undefined}
        value={reason}
        disabled={disabled}
        onChange={(event) => onReason(event.target.value)}
        rows={2}
      />
    </>
  );
}

/** The rows the panel does not decide on, each with why. */
function LeftOut({ id, left }: { id: string; left: { row: BulkRow; reason: string }[] }) {
  if (left.length === 0) return null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1.5">
      <h3 id={id} className="text-sm font-medium">
        Left out
      </h3>
      <ul className="flex flex-col gap-1 text-sm text-pretty text-muted-foreground">
        {left.map(({ row, reason }) => (
          <li key={row.id}>{reason}</li>
        ))}
      </ul>
    </section>
  );
}

/** Why Confirm waits, in a line beside it; empty once it may be pressed. */
function whyWaiting(state: {
  online: boolean;
  reading: boolean;
  outcome: string | undefined;
  outcomes: unknown[];
  reasonNeeded: boolean;
  reason: string;
  rested: string;
  waiting: BulkRow[];
}): string {
  if (!state.online) return OFFLINE_REASON;
  if (state.reading) return "Reading the cases.";
  if (state.outcomes.length === 0)
    return "These cases share no outcome to decide on together. Decide on them one at a time.";
  if (state.reasonNeeded && !state.reason.trim()) return `Enter a reason to ${state.outcome}.`;
  if (state.waiting.length > 0 || state.rested !== state.reason)
    return `Waiting for ${state.waiting.length || "every"} ${state.waiting.length === 1 ? "confirmation" : "confirmations"}.`;
  return "";
}

/**
 * One case in the panel: its number, title, and lead fact, the requirement, then the server's
 * confirmation and what it changes, with any warning, and once sent, where its decision stands.
 */
function CaseLine({
  row,
  confirmation,
  status,
}: {
  row: BulkRow;
  confirmation: Confirmation;
  status: DecideStatus | undefined;
}) {
  return (
    <li className="flex flex-col gap-1.5 px-3 py-2.5 text-sm">
      <div className="flex items-baseline gap-3">
        <span className="shrink-0 text-muted-foreground tabular-nums">Case {row.caseNumber}</span>
        <span className="min-w-0 flex-1 truncate font-medium">{row.title}</span>
        {row.fact && (
          <span className="shrink-0 text-muted-foreground tabular-nums">
            <span className="sr-only">{row.fact.label}: </span>
            {row.fact.text}
          </span>
        )}
      </div>
      {row.requirementName && <p className="text-muted-foreground">{row.requirementName}</p>}
      <ConfirmationLines confirmation={confirmation} />
      <StatusLine status={status} />
    </li>
  );
}

function ConfirmationLines({ confirmation }: { confirmation: Confirmation }) {
  switch (confirmation.state) {
    case "idle":
      return null;
    case "asking":
      return <p className="text-muted-foreground">Asking for the confirmation</p>;
    case "refused":
      return <p className="text-destructive">{confirmation.message} It will not be sent.</p>;
    case "failed":
      return (
        <p className="text-destructive">
          The confirmation could not be read.{" "}
          <Button variant="link" size="xs" className="px-0" onClick={confirmation.retry}>
            Ask again
          </Button>
        </p>
      );
    case "shown": {
      const { confirmation: sentence, difference } = confirmation.preview;
      return (
        <div className="flex flex-col gap-1.5">
          <p className="text-pretty">{sentence}</p>
          {difference.sentences.length > 0 && (
            <p className="text-pretty text-muted-foreground">{difference.sentences.join(" ")}</p>
          )}
          <Unattended sentences={difference.unattended} />
        </div>
      );
    }
  }
}

/** Where a decision sent stands, beside its case. */
function StatusLine({ status }: { status: DecideStatus | undefined }) {
  if (!status) return null;
  if (status.state === "refused")
    return (
      <Alert variant="destructive" role="status">
        <AlertTitle>{status.message}</AlertTitle>
        {status.changes.length > 0 && (
          <AlertDescription>
            {status.changes.map((sentence) => (
              <p key={sentence}>{sentence}</p>
            ))}
          </AlertDescription>
        )}
      </Alert>
    );
  const done = status.state === "done";
  const label = done ? "Done" : status.state === "waiting" ? "Waiting to send" : "Sending";
  return (
    <p
      className={cn(
        "flex items-center gap-1.5",
        done ? "text-foreground" : "text-muted-foreground",
      )}
    >
      {done ? <CheckIcon aria-hidden className="size-4" /> : <Spinner aria-hidden />}
      {label}
    </p>
  );
}
