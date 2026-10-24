import type { CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { ActorName } from "@/components/actor-name";
import { AnchoredForm } from "@/components/anchored-form";
import { CommandButton, OfflineNote } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { TextareaField, TextField } from "@/components/fields";
import type { DraftDetail } from "@/lib/act-drafts";
import { type Action, bind, useActions } from "@/lib/actions";
import { ApiError } from "@/lib/api";
import { casePreviewOptions } from "@/lib/case";
import type { Body } from "@/lib/command";
import { consequenceOf, sameConsequence } from "@/lib/decide-body";
import {
  draftedOutcome,
  type LostRace,
  useDecideOrDraft,
  useDecisionReason,
} from "@/lib/draft-decision";
import { focusShown, keepInView } from "@/lib/focus";
import { confirmsByShowing, useHeldSubmit } from "@/lib/held";
import { useOnline } from "@/lib/online";
import { useReturnAsks } from "@/lib/return-asks";
import { useUnsentText } from "@/lib/unsent";
import { HeldChecks } from "./held-checks";
import { ReturnAsks } from "./return-asks";
import { Unattended } from "./route-command";
import { DraftConflict } from "./your-draft";

type Outcome = RequirementEvaluation["outcomes"][number];
type Decide = Body<"decide">;

export const DECISION = "decision";
/** The decision's satisfying Outcome, which D and the turns to decide put focus on. */
const PRIMARY = "decision-primary";
/** Outcomes in the destructive colour, as status.tsx gives vetoed and rejected. */
const negative = new Set<string>(["rejects", "vetoes"]);
/** How long a typed condition or reason to submit past a Check rests before it is checked. */
const SETTLE_MS = 300;
/** How long a case arrived by auto-advance shows before a tap may decide it (touch has no hover). */
const TOUCH_ARRIVAL_MS = 400;

/** D puts focus on the decision's primary Outcome, as Linear's keys go to a control. */
export const DECIDE_KEY = bind("d");

/**
 * Puts focus on the decision's primary Outcome, else its first control, for a reader who turns to
 * decide, with the whole decision in view first: the Outcomes and the confirmation line under them,
 * which stands in for a confirm dialog, its end at the frame's end when it ran past it.
 */
export const focusDecision = () => {
  const decision = document.getElementById(DECISION);
  focusShown(
    document.getElementById(PRIMARY) ?? decision?.querySelector<HTMLElement>("button, textarea"),
  );
  // Kept in view as the requirement's later parts, its latest comments, arrive above it.
  const body = decision?.closest("section") ?? decision?.parentElement;
  if (decision && body) keepInView(decision, body);
};

/** The Outcomes in the order the row shows them: the satisfying one, Return, then the negative. */
const inRow = (primary: Outcome | undefined, rest: Outcome[]) => [
  ...(primary ? [primary] : []),
  ...rest.filter((o) => !negative.has(o.effect)),
  ...rest.filter((o) => negative.has(o.effect)),
];

/**
 * The decision's keys: D goes to it, and 1, 2, and 3 to its Outcomes, heard inside it: one that
 * takes words opens its layer, any other takes focus; neither sends.
 */
const decisionKeys = (count: number, outcomeAt: (index: number) => void): Action[] => [
  {
    id: "decision",
    label: "Go to the decision",
    key: DECIDE_KEY,
    scope: "requirement",
    kind: "focus",
    element: () => document.getElementById(DECISION),
    run: focusDecision,
  },
  ...Array.from({ length: Math.min(count, 9) }, (_, index) => ({
    id: `outcome:${index + 1}`,
    label: "Choose an outcome by its number",
    key: bind(String(index + 1), { local: true }),
    scope: "requirement" as const,
    kind: "focus" as const,
    run: () => outcomeAt(index),
  })),
];

/** The Outcome a digit names, pressed on a control of the decision that is not a field. */
function digitOf(event: KeyboardEvent) {
  const { target } = event;
  if (event.altKey || event.ctrlKey || event.metaKey || !(target instanceof HTMLElement)) return;
  if (target.isContentEditable || target.matches("input, textarea, select")) return;
  return /^[1-9]$/.test(event.key) ? Number(event.key) - 1 : undefined;
}

/**
 * `value` once it has rested `ms`, so typing is checked once it stops; a change that `same` says
 * is the same in what decides at once, as an ask ticked is, settles at once.
 */
function useSettled<T>(value: T, ms: number, same: (a: T, b: T) => boolean) {
  const [settled, setSettled] = useState(value);
  const now = JSON.stringify(value);
  if (now !== JSON.stringify(settled) && !same(value, settled)) setSettled(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(JSON.parse(now) as T), ms);
    return () => clearTimeout(timer);
  }, [now, ms]);
  return settled;
}

/** A body as it decides at once: its condition's and reasons' words aside, which settle. */
const discrete = (b: Decide | null) =>
  b && {
    ...consequenceOf(b),
    condition_text: b.condition_text ? "-" : "",
    check_overrides: b.check_overrides?.map(({ reason: _r, ...o }) => o),
  };
const sameDiscrete = (a: Decide | null, b: Decide | null) =>
  JSON.stringify(discrete(a)) === JSON.stringify(discrete(b));

/**
 * A press sends only if what it confirms was on screen as it began: the state as the pointer went
 * down or the key was pressed, else as the click came (a screen reader's), never one that arrived
 * between (challenge 6c). `began` hears the start; `take` answers the click.
 */
function usePressRule() {
  const atStart = useRef<boolean | null>(null);
  return {
    began: (ready: boolean) => {
      atStart.current = ready;
    },
    take: (ready: boolean) => {
      const was = atStart.current ?? ready;
      atStart.current = null;
      return was;
    },
  };
}

// Where the pointer last was, anywhere on the page, so a case that arrives by itself knows where
// the pointer stood as it came: a move is a pointer leaving that place, not a pointer event (a
// browser may send one with no movement once the page changes under a still pointer).
let lastPointer: { x: number; y: number } | null = null;
if (typeof document !== "undefined") {
  const note = (e: PointerEvent) => {
    lastPointer = { x: e.clientX, y: e.clientY };
  };
  document.addEventListener("pointermove", note, true);
  document.addEventListener("pointerdown", note, true);
}
/** The Outcome a decision's send names, for an event on it or inside it. */
const sendOf = (target: EventTarget) =>
  (target instanceof Element ? target.closest<HTMLElement>("button") : null)?.dataset.send;

/** How far the pointer must go from where it stood as a case arrived to show fresh intent. */
const MOVED_PX = 2;

/**
 * After My work moves on by itself to the next case (`arrived`), its Outcomes take a pointer press
 * only once the pointer has moved from where it stood as the case arrived, or they took focus from
 * the keyboard, or, for a tap, once the case has shown 400 ms: a press aimed at the case before
 * never decides this one (challenge 6e). A key press is always the reader's intent here.
 */
// Each case arrived by itself, by case and requirement, so a panel shown again as the case is
// read again keeps what the reader has shown of their intent, and where the pointer stood.
type Arrival = { armed: boolean; from: { x: number; y: number } | null; since: number };
const arrivals = new Map<string, Arrival>();

function useFreshIntent(place: string, arrived: boolean) {
  const [arrival] = useState((): Arrival => {
    if (!arrived) return { armed: true, from: null, since: 0 };
    const known = arrivals.get(place) ?? {
      armed: false,
      from: lastPointer,
      since: performance.now(),
    };
    arrivals.set(place, known);
    return known;
  });
  const pointer = useRef<string>("mouse");
  const onSend = (target: EventTarget) => sendOf(target) !== undefined;
  const away = (e: { clientX: number; clientY: number }) =>
    !arrival.from || Math.hypot(e.clientX - arrival.from.x, e.clientY - arrival.from.y) >= MOVED_PX;
  return {
    /** Heard on the decision, around its sends, the layers' among them. */
    handlers: {
      onPointerMoveCapture: (e: React.PointerEvent) => {
        if (onSend(e.target) && away(e)) arrival.armed = true;
      },
      onPointerDownCapture: (e: React.PointerEvent) => {
        pointer.current = e.pointerType;
      },
      onFocusCapture: (e: React.FocusEvent) => {
        if (e.target instanceof Element && e.target.matches(":focus-visible")) arrival.armed = true;
      },
    },
    /** A key pressed in the decision is the reader's own. */
    keyed: () => {
      arrival.armed = true;
    },
    /** Whether a press now is the reader's, on this case. */
    fresh: (detail: number) =>
      arrival.armed ||
      detail === 0 ||
      (pointer.current === "touch" && performance.now() - arrival.since >= TOUCH_ARRIVAL_MS),
  };
}

/**
 * One decision, laid out as GitHub's review box and Airwallex's decision footer keep their verbs:
 * one row of Outcomes that never moves, the satisfying one first, then Return, then the negative
 * ones; on a phone the row stacks, full width. The satisfying Outcome sends on one press once its
 * confirmation, under the row, shows. An Outcome that takes words, a reason it needs, a condition,
 * or a Return's asks, opens its layer above its button (a sheet on a phone), holding them, its own
 * confirmation, and its send; "Add a note" opens the satisfying Outcome's. Hover and focus render
 * nothing: they prefetch an Outcome's dry run alone. A dry run is asked for the Outcome, its asks,
 * its condition and its reasons to submit past a held Check, never the reason's words, so typing
 * never asks again; a press sends only when the confirmation for what it sends was on screen as it
 * began, and reads "Checking…" until then. D puts focus on the satisfying Outcome; 1, 2, and 3
 * open or focus the Outcomes in turn; Cmd or Ctrl with Enter sends from a layer.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function DecisionPanel({
  detail,
  requirement,
  fileLeads = false,
  onBehalfOf,
  onDecided,
  onLost,
  draft,
  arrived = false,
}: {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
  /** Adding a file leads, so the satisfying Outcome is not the primary button. */
  fileLeads?: boolean;
  /** The delegator the reader decides for, under a delegation in force (2). */
  onBehalfOf?: string | undefined;
  onDecided: (result: CaseDetail) => void;
  /** Hears a press another decision beat, to say so once the panel has gone. */
  onLost?: ((lost: LostRace) => void) | undefined;
  /** The reader's Draft of this decision, which the panel opens prefilled and sends (P-A4). */
  draft?: DraftDetail | undefined;
  /** Shown by My work moving on by itself after a decision, so a press needs fresh intent. */
  arrived?: boolean;
}) {
  const id = useId();
  const online = useOnline();
  const queryClient = useQueryClient();
  const { case: theCase, evaluation } = detail;
  const command = useDecideOrDraft(
    { projectId: theCase.project_id, caseId: theCase.id },
    draft,
    onLost,
  );
  // The reason is kept unsent on the server for the reader alone, so a reload or another device has
  // it; opened with a Draft, it is the Draft's.
  const unsentReason = useDecisionReason(theCase.id, requirement.id, draft);
  const reason = unsentReason.text;
  // The reviewer's own asks are kept the same way, one a line.
  const unsentAsks = useUnsentText({ case_id: theCase.id }, `asks:${requirement.id}`);
  const [condition, setCondition] = useState("");
  // The Outcome whose layer is open.
  const [open, setOpen] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  // Each press, so a notice from the press before ("Reviewed again") goes with it.
  const [sends, setSends] = useState(0);
  const press = usePressRule();
  const intent = useFreshIntent(`${theCase.id}:${requirement.id}`, arrived);

  const allowed = evaluation.actions.find(
    (a) =>
      a.command === "decide" && a.requirementId === requirement.id && a.onBehalfOf === onBehalfOf,
  )?.outcomes;
  const outcomes = requirement.outcomes.filter((o) => allowed?.includes(o.name));
  const primary = outcomes.find((o) => o.effect === "satisfies");
  const rest = outcomes.filter((o) => o !== primary);
  const row = inRow(primary, rest);
  const { missing } = requirement.evidence;
  const asksOn = detail.return_asks_setting !== null;
  const drafted = draft ? draftedOutcome(draft) : undefined;
  /** Whether an Outcome takes words in its layer before it is sent. */
  const takesWords = (o: Outcome) =>
    o.rationaleRequired ||
    o.conditionHint !== undefined ||
    (o.effect === "returns" && asksOn) ||
    (o.name === drafted && reason.trim() !== "");
  const buttons = useRef<HTMLDivElement>(null);
  const buttonOf = (name: string) =>
    [...(buttons.current?.querySelectorAll<HTMLElement>("button") ?? [])].find(
      (b) => b.dataset.outcome === name,
    ) ?? null;
  const outcomeAt = (index: number) => {
    const o = row[index];
    if (!o) return;
    // Focus on the Outcome first, so its layer gives it back as it closes.
    buttonOf(o.name)?.focus();
    if (takesWords(o)) setOpen(o.name);
  };
  useActions(decisionKeys(row.length, outcomeAt));
  const hint = outcomes.find((o) => o.name === open)?.conditionHint;
  const held = useHeldSubmit(command.error, { satisfying: primary?.name });
  const confirms = (outcome?: string) => confirmsByShowing(requirement.kind, held, outcome);
  const asks = useReturnAsks({
    projectId: theCase.project_id,
    caseId: theCase.id,
    requirementId: requirement.id,
    version: theCase.version,
    returning: rest.filter((o) => o.effect === "returns").map((o) => o.name),
    open: open ?? undefined,
    reason,
    enabled: asksOn,
    kept: { own: unsentAsks.text, setOwn: unsentAsks.keep },
  });

  const body = (outcome: string, rationale: string): Decide => ({
    requirement_id: requirement.id,
    outcome,
    ...(rationale.trim() ? { rationale } : {}),
    ...(onBehalfOf ? { on_behalf_of: onBehalfOf } : {}),
    ...(outcomes.find((o) => o.name === outcome)?.conditionHint !== undefined && condition.trim()
      ? { condition_text: condition.trim() }
      : {}),
    ...held.extra(outcome),
    ...asks.extra(outcome),
  });
  /** What a press on `outcome` sends: the reason only from its layer, where it is shown. */
  const sent = (outcome: string) => body(outcome, open === outcome ? reason : "");
  const previewOf = (b: Decide | null) =>
    casePreviewOptions("decide", {
      project_id: theCase.project_id,
      case_id: theCase.id,
      ...(b ?? { requirement_id: requirement.id, outcome: "" }),
    });
  // Each dry run is asked for without the reason, which changes nothing it reports.
  const primaryAsked = useSettled(
    primary ? consequenceBody(body(primary.name, "")) : null,
    SETTLE_MS,
    sameDiscrete,
  );
  const openAsked = useSettled(
    open && open !== primary?.name ? consequenceBody(body(open, "")) : null,
    SETTLE_MS,
    sameDiscrete,
  );
  const primaryPreview = useQuery({
    ...previewOf(primaryAsked),
    enabled: !!primaryAsked && online,
  });
  const openPreview = useQuery({
    ...previewOf(openAsked),
    enabled: openAsked !== null && confirms() && online,
  });
  /** The dry run that answers a press on `outcome` now, if it was asked for what it sends. */
  const askedFor = (outcome: string) => {
    const [preview, asked] =
      outcome === primary?.name ? [primaryPreview, primaryAsked] : [openPreview, openAsked];
    return sameConsequence(asked, sent(outcome)) ? preview : undefined;
  };
  /** Whether a press on `outcome` may send: its confirmation shows, or its dry run was refused. */
  const ready = (outcome: string) => {
    if (!confirms(outcome)) return true;
    const answered = askedFor(outcome);
    return (
      answered?.data !== undefined ||
      (answered?.error instanceof ApiError && answered.error.refusal !== undefined)
    );
  };
  /** The line under `outcome`: its confirmation, or what it changes, for the body it sends. */
  const confirmation = (outcome: string) => {
    const { data, error } = askedFor(outcome) ?? {};
    if (data) return confirms(outcome) ? data.confirmation : data.difference.sentences.join(" ");
    // While files are missing, the explanation and adding a file say why.
    return error instanceof ApiError && !fileLeads ? error.message : "";
  };
  /** Hovering or focusing an Outcome that takes words asks for its dry run, and shows nothing. */
  const prefetch = (o: Outcome) => () => {
    if (o !== primary && confirms() && online)
      void queryClient.prefetchQuery(previewOf(consequenceBody(body(o.name, ""))));
  };

  const error = command.error;
  const refusedAt = (code: string) =>
    error instanceof ApiError && error.refusal?.code === code ? error.refusal.message : undefined;
  const missingReason = refusedAt("rationale-required");
  const missingCondition = refusedAt("condition-required");
  const conflict = error instanceof ApiError && error.code === "conflict" ? error : undefined;

  const choose = async (outcome: string) => {
    setChosen(outcome);
    setSends((n) => n + 1);
    const result = await command.send(sent(outcome), { expectedVersion: theCase.version });
    setChosen(null);
    if (!result) return;
    unsentReason.clear();
    asks.clear();
    setCondition("");
    setOpen(null);
    onDecided(result);
  };
  /** Where a press on a send began: whether what it sends was confirmed on screen then. */
  const began = (target: EventTarget) => {
    const send = sendOf(target);
    if (send) press.began(ready(send));
  };

  // The conflict cleared, the reason kept, and focus on the drafted Outcome to press again.
  const reviewAgain = (outcome: string) => {
    command.reset();
    const o = outcomes.find((x) => x.name === outcome);
    if (o && takesWords(o)) setOpen(outcome);
    else focusShown(buttonOf(outcome));
  };

  const ids = {
    confirm: `${id}-confirm`,
    confirmOpen: `${id}-confirm-open`,
    reason: `${id}-reason`,
    condition: `${id}-condition`,
    help: `${id}-reason-description`,
    offline: `${id}-offline`,
  };
  // A reason or condition the server found missing takes focus, its message under it.
  useEffect(() => {
    if (missingReason) focusShown(document.getElementById(ids.reason));
  }, [missingReason, ids.reason]);
  useEffect(() => {
    if (missingCondition) focusShown(document.getElementById(ids.condition));
  }, [missingCondition, ids.condition]);

  const problems = (
    <>
      <DraftConflict
        key={sends}
        conflict={conflict}
        draft={command.viaDraft ? draft : undefined}
        onReviewAgain={reviewAgain}
      />
      {!conflict &&
        error &&
        !missingReason &&
        !missingCondition &&
        error.message !== (primary ? confirmation(primary.name) : "") && (
          <ErrorMessage error={error} />
        )}
    </>
  );

  /** The send of a decision that goes on one press: the satisfying Outcome in the row. */
  const sendButton = (o: Outcome) => (
    <CommandButton
      key={o.name}
      id={o === primary ? PRIMARY : undefined}
      data-outcome={o.name}
      variant={variantOf(o, o === primary && !fileLeads)}
      pending={chosen === o.name && command.isPending}
      checking={!ready(o.name) && online && !offWhile(o, command.isPending, missing)}
      steady
      disabled={offWhile(o, command.isPending, missing)}
      aria-describedby={
        [o === primary && ids.confirm, !online && ids.offline].filter(Boolean).join(" ") ||
        undefined
      }
      data-send={o.name}
      onClick={(event) => {
        const shown = press.take(ready(o.name));
        if (shown && intent.fresh(event.detail)) void choose(o.name);
      }}
      touch
      className={cn(
        "h-9 max-md:w-full md:min-w-24",
        negative.has(o.effect) && "border-destructive/40 bg-transparent dark:bg-transparent",
      )}
    >
      {o.name}
    </CommandButton>
  );

  /** The button that opens an Outcome's layer, or "Add a note" for the satisfying one's. */
  const openerButton = (o: Outcome, label: string, asNote: boolean) => (
    <Button
      id={!asNote && o === primary ? PRIMARY : undefined}
      data-outcome={asNote ? undefined : o.name}
      variant={asNote ? "ghost" : variantOf(o, o === primary && !fileLeads)}
      disabled={offWhile(o, command.isPending, missing) || !online}
      focusableWhenDisabled
      aria-describedby={!online ? ids.offline : undefined}
      onFocus={prefetch(o)}
      onPointerEnter={prefetch(o)}
      touch
      className={cn(
        "h-9 max-md:w-full",
        !asNote && "md:min-w-24",
        negative.has(o.effect) && "border-destructive/40 bg-transparent dark:bg-transparent",
      )}
    >
      {label}
    </Button>
  );

  /** What an Outcome's layer holds above its send: its words, its asks, its confirmation. */
  const layerFields = (o: Outcome) => (
    <>
      <TextareaField
        id={ids.reason}
        label="Reason"
        description={requirement.reasonHelp}
        problem={missingReason}
        value={reason}
        onChange={(event) => {
          unsentReason.keep(event.target.value);
          if (missingReason) command.reset();
        }}
        rows={3}
        alert
      />
      {o.conditionHint !== undefined && (
        <TextField
          id={ids.condition}
          label="Condition"
          description={hint}
          problem={missingCondition}
          value={condition}
          maxLength={200}
          alert
          onChange={(event) => {
            setCondition(event.target.value);
            if (missingCondition) command.reset();
          }}
        />
      )}
      {o.effect === "returns" && <ReturnAsks asks={asks} error={command.error} />}
      {problems}
      <div
        id={ids.confirmOpen}
        className="flex min-h-5 flex-col gap-2 text-sm text-pretty text-muted-foreground"
      >
        {confirmation(o.name)}
        <Unattended sentences={askedFor(o.name)?.data?.difference.unattended} />
      </div>
    </>
  );

  /**
   * An Outcome that takes words, or the satisfying one's note (`asNote`): its button opens its
   * layer, which holds its reason, its condition, a Return's asks, its confirmation, and its send.
   */
  const opener = (o: Outcome, label: string, asNote = false) => (
    <AnchoredForm
      key={asNote ? "note" : o.name}
      open={open === o.name && (!asNote || !takesWords(o))}
      onOpenChange={(next) => setOpen(next ? o.name : null)}
      title={o.name}
      side="top"
      wide={o.effect === "returns"}
      act={o.name}
      variant={variantOf(o, true)}
      pending={chosen === o.name && command.isPending}
      checking={!ready(o.name) && online}
      actProps={{ "data-send": o.name, "aria-describedby": ids.confirmOpen }}
      initialFocus={() => document.getElementById(ids.reason)}
      form={{
        // Sent only if its confirmation showed as the press or the key began (challenge 6c).
        handleSubmit: () => (press.take(ready(o.name)) ? choose(o.name) : undefined),
        reset: () => {
          unsentReason.clear();
          setCondition("");
        },
      }}
      trigger={openerButton(o, label, asNote)}
    >
      {layerFields(o)}
    </AnchoredForm>
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 1, 2, and 3 are heard from the decision's own buttons, which take focus.
    <div
      id={DECISION}
      className="flex flex-col gap-3"
      {...intent.handlers}
      onPointerDown={(event) => began(event.target)}
      onKeyDownCapture={(event) => {
        intent.keyed();
        if (event.key === "Enter" || event.key === " ") began(event.target);
      }}
      onKeyDown={(event) => {
        const index = digitOf(event);
        if (index === undefined || !row[index]) return;
        event.preventDefault();
        outcomeAt(index);
      }}
    >
      {onBehalfOf && (
        <p className="text-sm font-medium">
          Decide for <ActorName id={onBehalfOf} />
        </p>
      )}
      {open === null && problems}
      <HeldChecks
        id={id}
        submit={held}
        problems={held.problemsOf([error, command.sent], [primaryPreview.error, primaryAsked])}
      />
      <OfflineNote id={ids.offline} />
      <p role="status" className="sr-only">
        {command.isPending ? "Sending" : ""}
      </p>
      <div ref={buttons} className="flex flex-col gap-2 md:flex-row md:flex-wrap">
        {row.map((o) =>
          takesWords(o) ? opener(o, labelOf(o, asks.count, o.effect === "returns")) : sendButton(o),
        )}
        {primary && !takesWords(primary) && opener(primary, "Add a note", true)}
      </div>
      {/* The satisfying Outcome's confirmation keeps its line while it is read, so nothing moves. */}
      <div
        className={cn(
          "flex flex-col gap-2 text-sm text-pretty text-muted-foreground",
          primary && confirms(primary.name) ? "min-h-5" : "empty:hidden",
        )}
      >
        {primary && (
          <div id={ids.confirm} className="flex flex-col gap-2">
            <PrimaryLine
              line={confirmation(primary.name)}
              missing={missing}
              fileLeads={fileLeads}
            />
            <Unattended sentences={askedFor(primary.name)?.data?.difference.unattended} />
          </div>
        )}
      </div>
    </div>
  );
}

/** A body as its dry run is asked for: the reason left out, which a dry run answers without. */
const consequenceBody = (b: Decide): Decide => {
  const { rationale: _words, ...rest } = b;
  return rest;
};

/** A returning Outcome's label says how many asks wait on it: "Return · 2 asks". */
const labelOf = (o: Outcome, count: number, returns: boolean) =>
  returns && count > 0 ? `${o.name} · ${count === 1 ? "1 ask" : `${count} asks`}` : o.name;

/**
 * An Outcome's button is off while a press is sent, and a satisfying one while Evidence is missing:
 * the server refuses it for certain, so it is not offered as if it would record; the panel takes no
 * file, the add-file control beside it does.
 */
const offWhile = (o: Outcome, pending: boolean, missing: string[]) =>
  pending || (missing.length > 0 && o.effect.startsWith("satisfies"));

/**
 * The line under the satisfying Outcome: its confirmation or refusal; while a file leads, the
 * add-file control says what is missing, so a screen reader alone reads it here too.
 */
function PrimaryLine({
  line,
  missing,
  fileLeads,
}: {
  line: ReactNode;
  missing: string[];
  fileLeads: boolean;
}) {
  if (!fileLeads || missing.length === 0) return line;
  return <span className="sr-only">{missing.join(" ")}</span>;
}

/** The satisfying Outcome leads in the brand colour; a negative one is destructive, in outline. */
const variantOf = (o: Outcome, leads: boolean) =>
  leads ? "brand" : negative.has(o.effect) ? "destructive" : "outline";
