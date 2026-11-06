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
import { type Action, bind, singleKeysOn, useActions } from "@/lib/actions";
import { ApiError } from "@/lib/api";
import { casePreviewOptions, waitsForFiles } from "@/lib/case";
import type { Body } from "@/lib/command";
import { consequenceOf, sameConsequence } from "@/lib/decide-body";
import {
  draftedOutcome,
  type LostRace,
  useDecideOrDraft,
  useDecisionReason,
} from "@/lib/draft-decision";
import { focusShown, keepInView } from "@/lib/focus";
import { counted } from "@/lib/format";
import { confirmsByShowing, useHeldSubmit } from "@/lib/held";
import { useOnline } from "@/lib/online";
import { candidateKey, useReturnAsks } from "@/lib/return-asks";
import { sameValue } from "@/lib/same-value";
import { isSendKey } from "@/lib/send-keys";
import { useUnsentText } from "@/lib/unsent";
import { HeldChecks } from "./held-checks";
import { ReturnAsks } from "./return-asks";
import { NoOneAbleSentences } from "./route-command";
import { DraftConflict } from "./your-draft";

type Outcome = RequirementEvaluation["outcomes"][number];
type Decide = Body<"decide">;

export const DECISION = "decision";
/** The decision's satisfying Outcome, which D and the turns to decide put focus on. */
const PRIMARY = "decision-primary";
/** Outcomes in the destructive colour, as status.tsx gives vetoed and rejected. */
const negative = new Set<string>(["rejects", "vetoes"]);
/** How long a typed condition or reason to submit past a Check rests before it is checked. */
export const SETTLE_MS = 300;
/** How long the pointer rests on an Outcome before its dry run is asked for (review S2). */
const INTENT_MS = 150;
/** How long a dry run asked for on hover answers again without asking (review S2). */
const PREFETCH_STALE_MS = 30_000;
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
 * The decision's keys: D goes to it, and 1, 2, and 3 to its Outcomes, heard inside it and from no
 * control on the requirement (its heading, the page), so a Return from the open requirement is 2
 * then Cmd or Ctrl with Enter (EF-2): one that takes words opens its layer, any other takes focus;
 * neither sends.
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
    key: bind(String(index + 1), { fromNoControl: true }),
    scope: "requirement" as const,
    kind: "focus" as const,
    run: () => outcomeAt(index),
  })),
];

/**
 * The Outcome a digit names, pressed on a control of the decision that is not a field, and never
 * inside an open layer, whose rows and buttons keep their own keys.
 */
function digitOf(event: KeyboardEvent) {
  const { target } = event;
  if (event.altKey || event.ctrlKey || event.metaKey || !(target instanceof HTMLElement)) return;
  if (target.isContentEditable || target.matches("input, textarea, select")) return;
  if (target.closest('[role="dialog"]')) return;
  return /^[1-9]$/.test(event.key) ? Number(event.key) - 1 : undefined;
}

/**
 * `value` once it has rested `ms`, so typing is checked once it stops; a change that `same` says
 * is the same in what decides at once, as an ask ticked is, settles at once.
 */
function useSettled<T>(value: T, ms: number, same: (a: T, b: T) => boolean) {
  const [settled, setSettled] = useState(value);
  const now = JSON.stringify(value);
  if (!sameValue(value, settled) && !same(value, settled)) setSettled(value);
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
const sameDiscrete = (a: Decide | null, b: Decide | null) => sameValue(discrete(a), discrete(b));

/**
 * A press sends only if what it confirms was on screen as it began: the state as the pointer went
 * down or the key was pressed (Cmd or Ctrl with Enter in a layer among them), else as the click
 * came (a screen reader's), never one that arrived between (challenge 6c). What a press began with
 * lasts its own gesture alone: it is forgotten once the pointer or the key is let go and the click
 * that follows has been heard, so a press the button swallowed, or one dragged off it, never
 * decides a later one. `began` hears the start; `take` answers the click.
 */
function usePressRule() {
  const atStart = useRef<boolean | null>(null);
  const forget = () => {
    atStart.current = null;
  };
  return {
    began: (ready: boolean, by: "pointer" | "key") => {
      atStart.current = ready;
      const ends = by === "pointer" ? ["pointerup", "pointercancel"] : ["keyup"];
      const done = () => {
        for (const type of ends) window.removeEventListener(type, done, true);
        // After the click this gesture makes, which comes in the same task as its end.
        setTimeout(forget, 0);
      };
      for (const type of ends) window.addEventListener(type, done, true);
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
  const forget = () => arrivals.delete(place);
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
    /** Forgets the case's arrival, once it is decided. */
    forget,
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
  // The Outcome the reason was last written for, in its layer: a note written under "Add a note"
  // is the satisfying Outcome's, kept through Escape and sent with it from the row (review S1).
  const [wroteFor, setWroteFor] = useState<string | null>(null);
  // What a dropped press says, once, in the decision's status line (review S9).
  const [dropped, setDropped] = useState("");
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

  // The asks a Check found a concern about, which lead the Return's rows (review S4).
  const flagged = concernKeys(detail);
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
  /**
   * Whether the reason goes with `outcome`: from its layer, where it is shown, or with the
   * satisfying Outcome from the row while a note written for it waits ("Edit note").
   */
  const noteWaits = waitsAsNote(primary?.name, wroteFor, reason);
  const carries = (outcome: string) => open === outcome || (noteWaits && outcome === primary?.name);
  /** What a press on `outcome` sends. */
  const sent = (outcome: string) => body(outcome, carries(outcome) ? reason : "");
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
  const hover = useIntentPrefetch((o: Outcome) =>
    o === primary || !confirms() || !online || open === o.name
      ? null
      : previewOf(consequenceBody(body(o.name, ""))),
  );
  const prefetch = (o: Outcome) => () => hover.enter(o);
  const leave = (o: Outcome) => () => hover.leave(o);

  const error = command.error;
  const refusedAt = (code: string) =>
    error instanceof ApiError && error.refusal?.code === code ? error.refusal.message : undefined;
  const missingReason = refusedAt("rationale-required");
  const missingCondition = refusedAt("condition-required");
  const conflict = error instanceof ApiError && error.code === "conflict" ? error : undefined;

  const choose = async (outcome: string) => {
    setChosen(outcome);
    setDropped("");
    setSends((n) => n + 1);
    const asked = sent(outcome);
    const result = await command.send(asked, { expectedVersion: theCase.version });
    setChosen(null);
    if (!result) return;
    // Only words sent are forgotten: a reason written for another Outcome stays (review S1).
    if (asked.rationale) unsentReason.clear();
    asks.clear();
    setCondition("");
    setWroteFor(null);
    setOpen(null);
    intent.forget();
    onDecided(result);
  };
  /** Where a press on a send began: whether what it sends was confirmed on screen then. */
  const began = (target: EventTarget, by: "pointer" | "key") => {
    const send = sendOf(target);
    if (send) start(send, by);
  };
  /** A press begun on `outcome`'s send; one begun before its confirmation says so at once (S9). */
  const start = (outcome: string, by: "pointer" | "key") => {
    const shown = ready(outcome);
    press.began(shown, by);
    if (!shown) setDropped(checkingLine(outcome));
  };
  /**
   * A press on `outcome`'s send, sent only when what it sends was confirmed as it began and, on a
   * case My work moved on to, it is the reader's own; a dropped press says why (review S9).
   */
  const pressed = (outcome: string, detail: number) => {
    if (!press.take(ready(outcome))) {
      setDropped(checkingLine(outcome));
      return;
    }
    if (!intent.fresh(detail)) {
      setDropped(`Case ${theCase.number} is new here. Press ${outcome} again to decide it.`);
      return;
    }
    return choose(outcome);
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
      write={{ isPending: chosen === o.name && command.isPending }}
      checking={!ready(o.name) && online && !offWhile(o, command.isPending, missing)}
      disabled={offWhile(o, command.isPending, missing)}
      aria-describedby={
        [o === primary && ids.confirm, !online && ids.offline].filter(Boolean).join(" ") ||
        undefined
      }
      data-send={o.name}
      onClick={(event) => void pressed(o.name, event.detail)}
      touch
      className={cn(
        "h-9 max-md:w-full md:min-w-24",
        negative.has(o.effect) && "border-destructive/40 bg-transparent dark:bg-transparent",
      )}
    >
      {o.name}
    </CommandButton>
  );

  /**
   * The button that opens an Outcome's layer, or "Add a note" ("Edit note" while one waits) for
   * the satisfying one's. Its width is its widest label's, so an ask added ("Return · 2 asks") or
   * a note kept moves nothing beside it (review S5).
   */
  const openerButton = (o: Outcome, label: string, widest: string, asNote: boolean) => (
    <Button
      id={!asNote && o === primary ? PRIMARY : undefined}
      data-outcome={asNote ? undefined : o.name}
      variant={asNote ? "ghost" : variantOf(o, o === primary && !fileLeads)}
      disabled={offWhile(o, command.isPending, missing) || !online}
      focusableWhenDisabled
      aria-describedby={!online ? ids.offline : undefined}
      onFocus={prefetch(o)}
      onPointerEnter={prefetch(o)}
      onPointerLeave={leave(o)}
      onBlur={leave(o)}
      touch
      className={cn(
        "h-9 max-md:w-full",
        !asNote && "md:min-w-24",
        negative.has(o.effect) && "border-destructive/40 bg-transparent dark:bg-transparent",
      )}
    >
      <Steady label={label} widest={widest} />
    </Button>
  );

  /** What an Outcome's layer holds above its send: its words, its asks, its confirmation. */
  const layerFields = (o: Outcome) => (
    <>
      <TextareaField
        id={ids.reason}
        label="Reason"
        // The Outcome this layer sends, not the Requirement's whole set: approving never reads
        // "Needed for Return." (clarity critique, decider).
        description={o.rationaleRequired ? "Required." : "Optional."}
        problem={missingReason}
        value={reason}
        onChange={(event) => {
          unsentReason.keep(event.target.value);
          setWroteFor(o.name);
          if (missingReason) command.reset();
        }}
        rows={3}
        alert
      />
      {/* The middle scrolls, so the layer fits its screen with its reason and send in view (S3). */}
      <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1">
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
        {o.effect === "returns" && (
          <ReturnAsks asks={asks} error={command.error} flagged={(key) => flagged.has(key)} />
        )}
        {problems}
        <div
          id={ids.confirmOpen}
          className="flex min-h-5 flex-col gap-2 text-sm text-pretty text-muted-foreground"
        >
          {confirmation(o.name)}
          <NoOneAbleSentences sentences={askedFor(o.name)?.data?.difference.noOneAble} />
        </div>
      </div>
    </>
  );

  /**
   * An Outcome that takes words, or the satisfying one's note (`asNote`): its button opens its
   * layer, which holds its reason, its condition, a Return's asks, its confirmation, and its send.
   */
  const opener = (o: Outcome, label: string, widest: string, asNote = false) => (
    <AnchoredForm
      key={asNote ? "note" : o.name}
      open={open === o.name && (!asNote || !takesWords(o))}
      onOpenChange={(next) => setOpen(next ? o.name : null)}
      title={o.name}
      side="top"
      wide={o.effect === "returns"}
      tall
      act={o.name}
      variant={variantOf(o, true)}
      pending={chosen === o.name && command.isPending}
      checking={!ready(o.name) && online}
      actProps={{ "data-send": o.name, "aria-describedby": ids.confirmOpen }}
      initialFocus={() => document.getElementById(ids.reason)}
      form={{
        // Sent only if its confirmation showed as the press or the key began (challenge 6c).
        handleSubmit: () => pressed(o.name, 1),
        reset: () => {
          unsentReason.clear();
          setWroteFor(null);
          setCondition("");
        },
      }}
      trigger={openerButton(o, label, widest, asNote)}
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
      onPointerDown={(event) => began(event.target, "pointer")}
      onKeyDownCapture={(event) => {
        intent.keyed();
        const at = keyStart(event, open);
        if (at === "layer") start(open as string, "key");
        else if (at === "control") began(event.target, "key");
      }}
      onKeyDown={(event) => {
        // A digit is a single key, which the person may have turned off (KB-7).
        if (!singleKeysOn()) return;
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
        {row.map((o) => (takesWords(o) ? opener(o, ...labelsOf(o, asks.count)) : sendButton(o)))}
        {primary && !takesWords(primary) && opener(primary, ...noteLabels(noteWaits), true)}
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
            <NoOneAbleSentences sentences={askedFor(primary.name)?.data?.difference.noOneAble} />
          </div>
        )}
      </div>
      {/* Why a press did nothing, under the row, so it moves nothing above it (review S9). */}
      <p role="status" className="text-sm text-pretty text-muted-foreground empty:hidden">
        {dropped}
      </p>
    </div>
  );
}

/**
 * Hovering or focusing an Outcome that takes words asks for its dry run after a moment of intent,
 * and shows nothing; leaving before cancels it, and one asked within 30 s is not asked again
 * (review S2; case events and conflicts drop the previews as ever). `optionsOf` answers null for
 * an Outcome whose dry run is not to be asked this way.
 */
function useIntentPrefetch<O>(
  optionsOf: (o: O) => { queryKey: readonly unknown[]; queryFn?: unknown } | null,
) {
  const queryClient = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  return {
    enter: (o: O) => {
      clearTimeout(timer.current);
      const options = optionsOf(o);
      if (!options) return;
      timer.current = setTimeout(() => {
        void queryClient.prefetchQuery({
          ...(options as Parameters<typeof queryClient.prefetchQuery>[0]),
          staleTime: PREFETCH_STALE_MS,
        });
      }, INTENT_MS);
    },
    leave: (o: O) => {
      clearTimeout(timer.current);
      const options = optionsOf(o);
      if (options) void queryClient.cancelQueries({ queryKey: options.queryKey });
    },
  };
}

/**
 * Where a key press begins a press: Cmd or Ctrl with Enter in an open layer is a press on its
 * send, begun now (review B1); Enter or Space on a control begins a press on it.
 */
const keyStart = (event: KeyboardEvent, open: string | null) => {
  if (isSendKey(event) && open) return "layer";
  return event.key === "Enter" || event.key === " " ? "control" : null;
};

/** An opener's label and its widest form: a returning one with up to 9 asks counted. */
const labelsOf = (o: Outcome, count: number): [string, string] => {
  const returns = o.effect === "returns";
  return [labelOf(o, count, returns), labelOf(o, returns ? 9 : 0, returns)];
};

/** Whether a note written for the satisfying Outcome waits on it, words and all. */
const waitsAsNote = (primary: string | undefined, wroteFor: string | null, reason: string) =>
  primary !== undefined && wroteFor === primary && reason.trim() !== "";

/** "Add a note", or "Edit note" while one waits, at the width of the longer. */
const noteLabels = (waits: boolean): [string, string] => [
  waits ? "Edit note" : "Add a note",
  "Add a note",
];

/** The asks about each Check that found a concern on the case, by key. */
const concernKeys = (detail: CaseDetail) =>
  new Set(
    [
      ...detail.evidence.flatMap((e) => e.checks),
      ...Object.values(detail.requirement_checks).flat(),
    ]
      .filter((c) => c.result === "concern")
      .map((c) => candidateKey({ about: { check: c.check_id } })),
  );

/** What a press made before its confirmation showed says, for `outcome`. */
const checkingLine = (outcome: string) =>
  `Still checking what ${outcome} does. Press it again once that shows.`;

/** A label at the width of its widest form, so a change of label moves nothing beside it. */
function Steady({ label, widest }: { label: string; widest: string }) {
  if (label === widest) return label;
  return (
    <span className="grid tabular-nums">
      <span className="col-start-1 row-start-1">{label}</span>
      <span aria-hidden className="invisible col-start-1 row-start-1">
        {widest}
      </span>
    </span>
  );
}

/**
 * A body as its dry run is asked for: the reason left out, which a dry run answers without, and an
 * ask in the reviewer's own words by a stand-in for its words, which change nothing a dry run
 * reports, so typing one asks for nothing again (review S10).
 */
const consequenceBody = (b: Decide): Decide => {
  const { rationale: _words, ...rest } = b;
  if (!rest.asks) return rest;
  return {
    ...rest,
    asks: rest.asks.map((a) => ("other" in a.about ? { ...a, text: "-" } : a)),
  };
};

/** A returning Outcome's label says how many asks wait on it: "Return · 2 asks". */
const labelOf = (o: Outcome, count: number, returns: boolean) =>
  returns && count > 0 ? `${o.name} · ${counted(count, "ask")}` : o.name;

/**
 * An Outcome's button is off while a press is sent, and a satisfying one while Evidence is missing:
 * the server refuses it for certain, so it is not offered as if it would record; the panel takes no
 * file, the add-file control beside it does.
 */
const offWhile = (o: Outcome, pending: boolean, missing: string[]) =>
  pending || waitsForFiles(o, missing);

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
