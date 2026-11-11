import { Alert, AlertDescription, AlertTitle } from "@ofrecord/ui/components/alert";
import { Button } from "@ofrecord/ui/components/button";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { cn } from "@ofrecord/ui/lib/utils";
import { useForm, useStore } from "@tanstack/react-form";
import { type UseQueryResult, useQueries, useQueryClient } from "@tanstack/react-query";
import { CheckIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { NoOneAbleSentences } from "@/components/case/route-command";
import { Check, TextareaField } from "@/components/fields";
import { DialogForm, FormDialog, LayerFooter } from "@/components/form-dialog";
import { RadioChoice } from "@/components/radio-choice";
import { useRested } from "@/hooks/use-rested";
import { ApiError } from "@/lib/api";
import { type DecideItem, type DecideStatus, sendDecisions } from "@/lib/bulk";
import {
  type BulkRow,
  commonOutcomes,
  decidedSentence,
  decisionsOf,
  type Judged,
  judge,
  needsReason,
  readiness,
} from "@/lib/bulk-decide";
import { caseOptions, casePreviewOptions, type Preview } from "@/lib/case";
import type { Body } from "@/lib/command";
import { counted } from "@/lib/format";
import { useOnline } from "@/lib/online";
import { useActorNames } from "@/lib/tables";

/** How long the reason rests before the confirmations are asked for again with it. */
export const REASON_REST_MS = 400;

/**
 * The body each row's decision sends: its requirement, the Outcome, the reason, if any, and the
 * check runs whose concerns it was judged beside, so the server refuses it should one be found since,
 * or a check still runs (clarity critique, decider).
 */
const bodyOf = (
  row: BulkRow,
  outcome: string,
  reason: string,
  seen: readonly string[],
): Body<"decide"> => ({
  requirement_id: row.requirementId ?? "",
  outcome,
  ...(reason.trim() ? { rationale: reason } : {}),
  concerns_seen: [...seen],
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
  // The caller clears the rows as it closes: the last ones asked for stay shown while it does,
  // and what was typed for them stays until Cancel or Done, or a new selection, starts afresh.
  const [shown, setShown] = useState(rows);
  if (rows.length > 0 && rows !== shown) setShown(rows);
  const [round, setRound] = useState(0);
  // Opened again after its decisions were sent (closed by Escape on the results), it starts from
  // the form, for the selection as it now is.
  const sent = useRef(false);
  useEffect(() => {
    if (open && sent.current) {
      sent.current = false;
      setRound((r) => r + 1);
    }
  }, [open]);
  // The rows that still need a look once the decisions answered, said once as it closes, by Done,
  // Escape, a press outside, or Back alike.
  const left = useRef<string[] | null>(null);
  const change = (next: boolean) => {
    if (!next && left.current) {
      onClosed(left.current);
      left.current = null;
    }
    onOpenChange(next);
  };
  return (
    <FormDialog
      open={open}
      onOpenChange={change}
      size="lg"
      title={`Decide on ${counted(shown.length, "case")}`}
      description="Each case gets its own decision under your name, sent once its confirmation is shown."
    >
      <Panel
        key={`${round} ${shown.map((row) => row.id).join(" ")}`}
        rows={shown}
        open={open}
        onSent={(needing) => {
          sent.current = true;
          left.current = needing;
        }}
        onClose={(needing) => {
          if (needing) left.current = needing;
          change(false);
          setRound((r) => r + 1);
        }}
      />
    </FormDialog>
  );
}

/** The rows as their cases read: which the panel decides on, which it leaves out and why, and the Outcomes they share. */
function useJudged(rows: BulkRow[], open: boolean) {
  const nameOf = useActorNames();
  const details = useQueries({
    queries: rows.map((row) => ({
      ...caseOptions(row.projectId, row.caseId),
      enabled: open && row.requirementId !== undefined && !row.onBehalfOf,
    })),
  });
  const judged = rows.map((row, index) => judge(row, details[index]?.data, nameOf));
  const known = judged.filter((j): j is Judged => j !== undefined);
  const { ready, flagged } = readiness(
    rows.flatMap((row, index) => {
      const j = judged[index];
      return j?.ok ? [{ row, concerns: j.concerns }] : [];
    }),
  );
  return {
    detailOf: (row: BulkRow) => details[rows.indexOf(row)]?.data,
    /** The concerns a row was judged beside, which its decision names. */
    seenOf: (row: BulkRow) => {
      const j = judged[rows.indexOf(row)];
      return j?.ok ? j.concerns : [];
    },
    reading: known.length < judged.length,
    known,
    ready: ready.map((r) => r.row),
    flagged,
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
function useSending(rows: BulkRow[], onSent: (left: string[]) => void) {
  const queryClient = useQueryClient();
  const [statuses, setStatuses] = useState<ReadonlyMap<string, DecideStatus>>(new Map());
  const [summary, setSummary] = useState<string | undefined>(undefined);
  const send = async (
    outcome: string,
    items: DecideItem[],
    unsent: ReadonlyMap<string, DecideStatus>,
  ) => {
    setStatuses((was) => new Map([...was, ...unsent]));
    const final = await sendDecisions(queryClient, items, (row, status) =>
      setStatuses((was) => new Map(was).set(row, status)),
    );
    setSummary(decidedSentence(outcome, [...unsent.values(), ...final.values()]));
    // The rows that still need a look: refused, left out, or never sent.
    const ended = new Map([...unsent, ...final]);
    onSent(rows.filter((row) => ended.get(row.id)?.state !== "done").map((row) => row.id));
  };
  return {
    statuses,
    summary,
    sending: statuses.size > 0 && summary === undefined,
    sent: summary !== undefined,
    send,
  };
}

function Panel({
  rows,
  open,
  onSent,
  onClose,
}: {
  rows: BulkRow[];
  open: boolean;
  /** Its decisions have all answered, with the rows that still need a look: a reopening starts afresh. */
  onSent: (left: string[]) => void;
  /** Closes it: Done with the rows `onSent` named, Cancel with every row still selected. */
  onClose: (left?: string[]) => void;
}) {
  const id = useId();
  const online = useOnline();
  const {
    detailOf,
    seenOf,
    reading,
    known,
    ready: clean,
    flagged,
    left,
    outcomes,
  } = useJudged(rows, open);
  // A case a Check found a concern on is decided with the others only once the reader includes it.
  const [taken, setTaken] = useState<ReadonlySet<string>>(new Set());
  const included = [...clean, ...flagged.flatMap((f) => (taken.has(f.row.id) ? [f.row] : []))];
  const sending = useSending(rows, onSent);
  const form = useDecideForm((value) => confirm(value.outcome || outcomes[0]?.name, value.reason));
  const chosen = useStore(form.store, (state) => state.values.outcome);
  const reason = useStore(form.store, (state) => state.values.reason);
  const outcome = chosen || outcomes[0]?.name;
  const rested = useRested(reason, REASON_REST_MS);
  const reasonNeeded = outcome !== undefined && needsReason(known, outcome);
  const idle = !(sending.sending || sending.sent);
  // Asked for while open, once an Outcome is chosen and, where it needs one, a reason given.
  const asked = open && idle && outcome !== undefined && (!reasonNeeded || rested.trim() !== "");
  const confirmations = useConfirmations(
    included,
    (row) => bodyOf(row, outcome ?? "", rested, seenOf(row)),
    asked,
  );
  const { shown, waiting } = confirmations;
  // Every confirmation in hand for exactly the reason typed: nothing goes before (tier 4).
  const ready = online && !reading && shown.length > 0 && waiting.length === 0 && rested === reason;
  function confirm(decided: string | undefined, typed: string) {
    if (!ready || decided === undefined) return;
    // Each against its case as the reader last saw it: the read it was judged from, kept current
    // by every command's answer. A row whose case has no read is marked refused, not sent.
    const { items, unsent } = decisionsOf(shown, detailOf, (row) =>
      bodyOf(row, decided, typed, seenOf(row)),
    );
    return sending.send(decided, items, unsent);
  }
  const why = whyWaiting({
    reading,
    outcome,
    outcomes,
    reasonNeeded,
    reason,
    rested,
    waiting,
    none: included.length === 0 && flagged.length > 0,
  });
  const count = counted(shown.length, "case");
  const footer = footerOf(sending, why);
  // Said as it changes while the form is out ("Sending"); once sent, Done takes focus and says it.
  const line = (
    <p
      id={`${id}-result`}
      role={sending.sent ? undefined : "status"}
      className="text-sm text-pretty text-muted-foreground sm:mr-auto"
    >
      {footer.line}
    </p>
  );
  /** A case's line: its lead fact as read, its confirmation, and where its decision stands. */
  const lineOf = (row: BulkRow) => ({
    row: { ...row, fact: row.fact ?? detailOf(row)?.facts[0] },
    confirmation: confirmations.of(row),
    status: sending.statuses.get(row.id),
  });
  const body = (
    <div className="flex flex-col gap-4">
      {outcomes.length > 0 && (
        <DecisionFields
          id={id}
          form={form}
          outcomes={outcomes.map((o) => o.name)}
          outcome={outcome}
          reasonNeeded={reasonNeeded}
          disabled={!idle}
        />
      )}
      {clean.length > 0 && (
        <section aria-label="Cases to decide on">
          <ul className="flex flex-col divide-y rounded-lg border">
            {clean.map((row) => (
              <CaseLine key={row.id} {...lineOf(row)} />
            ))}
          </ul>
        </section>
      )}
      {flagged.length > 0 && (
        <section aria-labelledby={`${id}-flagged`} className="flex flex-col gap-1.5">
          <h3 id={`${id}-flagged`} className="text-sm font-medium">
            {`${counted(flagged.length, "case")} with concerns`}
          </h3>
          <p className="text-sm text-pretty text-muted-foreground">
            Not decided with the others unless you include them.
          </p>
          <ul className="flex flex-col divide-y rounded-lg border">
            {flagged.map(({ row, concerns }) => (
              <CaseLine
                key={row.id}
                {...lineOf(row)}
                concerns={concerns.length}
                include={
                  <Check
                    id={`${id}-include-${row.id}`}
                    label={`Include Case ${row.caseNumber}`}
                    checked={taken.has(row.id)}
                    disabled={!idle}
                    onChange={(checked) =>
                      setTaken((was) => {
                        const next = new Set(was);
                        if (checked) next.add(row.id);
                        else next.delete(row.id);
                        return next;
                      })
                    }
                  />
                }
              />
            ))}
          </ul>
        </section>
      )}
      <LeftOut id={`${id}-left`} left={left} />
    </div>
  );
  if (sending.sent)
    return (
      <div className="flex flex-col gap-4">
        {body}
        <LayerFooter className="sm:items-center">
          {line}
          <Button
            touch
            // The result's one act, which says it, replaces the act and takes focus (KB-4).
            autoFocus
            aria-describedby={`${id}-result`}
            onClick={() => onClose()}
          >
            Done
          </Button>
        </LayerFooter>
      </div>
    );
  return (
    <DialogForm
      form={{ handleSubmit: form.handleSubmit, reset: () => onClose(rows.map((r) => r.id)) }}
      label={`Decide on ${counted(rows.length, "case")}`}
      act={`${outcome ?? "Decide"} ${count}`}
      pending={sending.sending}
      secondary={line}
      actProps={{ disabled: !ready }}
    >
      {body}
    </DialogForm>
  );
}

/** The footer's line: what the sending came to, Sending while it is out, else why it waits. */
const footerOf = (sending: { summary: string | undefined; sending: boolean }, why: string) => ({
  line: sending.summary ?? (sending.sending ? "Sending" : why),
});

/** The panel's two fields, the Outcome (empty for the first offered) and the reason. */
const useDecideForm = (onSubmit: (value: { outcome: string; reason: string }) => unknown) =>
  useForm({ defaultValues: { outcome: "", reason: "" }, onSubmit: ({ value }) => onSubmit(value) });
type DecideForm = ReturnType<typeof useDecideForm>;

/** The one Outcome for every case, as a row of choices, and the one reason. */
function DecisionFields({
  id,
  form,
  outcomes,
  outcome,
  reasonNeeded,
  disabled,
}: {
  id: string;
  form: DecideForm;
  outcomes: string[];
  outcome: string | undefined;
  reasonNeeded: boolean;
  disabled: boolean;
}) {
  return (
    <>
      <form.Field name="outcome">
        {(field) => (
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
                  onChange={() => field.handleChange(name)}
                />
              ))}
            </div>
          </fieldset>
        )}
      </form.Field>
      <form.Field name="reason">
        {(field) => (
          <TextareaField
            id={`${id}-reason`}
            label="Reason"
            description={
              reasonNeeded
                ? `Needed for ${outcome}. The same reason goes on every case.`
                : "Optional. The same reason goes on every case."
            }
            value={field.state.value}
            disabled={disabled}
            onChange={(event) => field.handleChange(event.target.value)}
            rows={2}
          />
        )}
      </form.Field>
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
  reading: boolean;
  outcome: string | undefined;
  outcomes: unknown[];
  reasonNeeded: boolean;
  reason: string;
  rested: string;
  waiting: BulkRow[];
  /** Every case it could decide on has concerns, and none is included. */
  none: boolean;
}): string {
  if (state.reading) return "Reading the cases.";
  if (state.none) return "Include a case with concerns to decide on it.";
  if (state.outcomes.length === 0)
    return "These cases share no outcome to decide on together. Decide on them one at a time.";
  if (state.reasonNeeded && !state.reason.trim()) return `Enter a reason to ${state.outcome}.`;
  if (state.waiting.length > 0 || state.rested !== state.reason)
    return state.waiting.length === 0
      ? "Waiting for the confirmations."
      : `Waiting for ${counted(state.waiting.length, "confirmation")}.`;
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
  concerns,
  include,
}: {
  row: BulkRow;
  confirmation: Confirmation;
  status: DecideStatus | undefined;
  /** How many Checks found a concern on it, for a case decided only once included. */
  concerns?: number;
  include?: ReactNode;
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
      {concerns !== undefined && <p className="text-warning">{counted(concerns, "concern")}</p>}
      {include}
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
          <NoOneAbleSentences sentences={difference.noOneAble} />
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
