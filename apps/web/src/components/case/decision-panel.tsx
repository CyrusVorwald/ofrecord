import type { CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { ActorName } from "@/components/actor-name";
import { CommandButton, OfflineNote } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { TextareaField, TextField } from "@/components/fields";
import type { DraftDetail } from "@/lib/act-drafts";
import { type Action, bind, useActions } from "@/lib/actions";
import { ApiError } from "@/lib/api";
import { awaitsConfirmation, casePreviewOptions, previewFor } from "@/lib/case";
import type { Body } from "@/lib/command";
import { type LostRace, useDecideOrDraft, useDecisionReason } from "@/lib/draft-decision";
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

export const DECISION = "decision";
/** The decision's satisfying Outcome, which D and the turns to decide put focus on. */
const PRIMARY = "decision-primary";
/** Outcomes in the destructive colour, as status.tsx gives vetoed and rejected. */
const negative = new Set<string>(["rejects", "vetoes"]);

/**
 * A press before its Outcome's confirmation arrived, which asks for it and sends nothing (tier 4 is
 * never sent unseen): once the confirmation shows, it says to press again, so a quick press is never
 * taken for nothing (exploratory X-N1).
 */
function useEarlyPress() {
  const [pressed, setPressed] = useState<string | null>(null);
  return {
    mark: (outcome: string) => setPressed(outcome),
    clear: () => setPressed(null),
    line: (outcome: string, confirmed: unknown) =>
      pressed === outcome && confirmed ? (
        <span className="text-foreground">Press {outcome} again to send it.</span>
      ) : null,
  };
}

/**
 * A reason no Outcome needs, behind "Add a note" until the reader wants one or has one, as DocuSign's
 * correct and resend asks for nothing to be explained (exploratory X-N14); otherwise the field.
 */
function QuietNote({
  quiet,
  outcomes,
  text,
  problem,
  fieldId,
  children,
}: {
  quiet: boolean;
  outcomes: readonly Outcome[];
  text: string;
  problem: string | undefined;
  fieldId: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (open) document.getElementById(fieldId)?.focus();
  }, [open, fieldId]);
  const needed = outcomes.some((o) => o.rationaleRequired);
  if (!quiet || needed || open || text || problem) return children;
  return (
    <div>
      <Button variant="ghost" size="sm" touch onClick={() => setOpen(true)}>
        Add a note
      </Button>
    </div>
  );
}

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

/** The decision's keys: D goes to it, and 1, 2, and 3 to its Outcomes, heard inside it. */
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
    label: "Go to an outcome by its number",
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
 * One decision, laid out as GitHub's review box and Linear's status change are: the reason, and
 * the condition where an Outcome sets one, inline above one row of Outcomes, the satisfying one
 * first, then Return, then the negative ones; on a phone the row stacks, full width. The intended
 * Outcome's confirmation shows under the row. Another Outcome's confirmation is asked for when its
 * button gains focus or the pointer rests on it, with the reason as typed then, and so is the
 * satisfying Outcome's while it carries reasons to submit past a held Check; a confirmation shows
 * only for exactly the body its press sends. A reason or condition the server finds missing takes
 * focus with its message. D puts focus on the satisfying Outcome; 1, 2, and 3 on the Outcomes in
 * turn, and Enter on one sends it as a press does.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function DecisionPanel({
  detail,
  requirement,
  fileLeads = false,
  onBehalfOf,
  onDecided,
  onLost,
  quietReason = false,
  draft,
}: {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
  /** Adding a file leads, so the satisfying Outcome is not the primary button. */
  fileLeads?: boolean;
  /** The delegator the reader decides for, under a delegation in force (2). */
  onBehalfOf?: string | undefined;
  onDecided: (result: CaseDetail) => void;
  /**
   * The reason waits behind "Add a note" while no Outcome needs one, as on a delivery failure's
   * acknowledgement, which is about the notice and asks nothing to be explained.
   */
  quietReason?: boolean;
  /** Hears a press another decision beat, to say so once the panel has gone. */
  onLost?: ((lost: LostRace) => void) | undefined;
  /** The reader's Draft of this decision, which the panel opens prefilled and sends (P-A4). */
  draft?: DraftDetail | undefined;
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
  const setReason = unsentReason.keep;
  // The reviewer's own asks are kept the same way, one a line.
  const unsentAsks = useUnsentText({ case_id: theCase.id }, `asks:${requirement.id}`);
  const [condition, setCondition] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  // Each press, so a notice from the press before ("Reviewed again") goes with it.
  const [sends, setSends] = useState(0);
  // The body a dry run was asked for on intent.
  const [intent, setIntent] = useState<Body<"decide"> | null>(null);

  const allowed = evaluation.actions.find(
    (a) =>
      a.command === "decide" && a.requirementId === requirement.id && a.onBehalfOf === onBehalfOf,
  )?.outcomes;
  const outcomes = requirement.outcomes.filter((o) => allowed?.includes(o.name));
  const primary = outcomes.find((o) => o.effect === "satisfies");
  const rest = outcomes.filter((o) => o !== primary);
  const { missing } = requirement.evidence;
  const buttons = useRef<HTMLDivElement>(null);
  const outcomeAt = (index: number) => buttons.current?.querySelectorAll("button")[index]?.focus();
  useActions(decisionKeys(outcomes.length, outcomeAt));
  // The Outcomes that set a condition (2): their text goes with them alone, and the field reads the
  // hint of the one intended.
  const conditional = outcomes.filter((o) => o.conditionHint !== undefined);
  const hint = (conditional.find((o) => o.name === intent?.outcome) ?? conditional[0])
    ?.conditionHint;
  const held = useHeldSubmit(command.error, { satisfying: primary?.name });
  const confirms = (outcome?: string) => confirmsByShowing(requirement.kind, held, outcome);
  const asks = useReturnAsks({
    projectId: theCase.project_id,
    caseId: theCase.id,
    requirementId: requirement.id,
    returning: rest.filter((o) => o.effect === "returns").map((o) => o.name),
    intended: intent?.outcome,
    reason,
    enabled: detail.return_asks_setting !== null,
    kept: {
      own: unsentAsks.text.split("\n").filter((line) => line.trim() !== ""),
      setOwn: (own) => unsentAsks.keep(own.join("\n")),
    },
  });

  const body = (outcome: string, rationale: string) => ({
    requirement_id: requirement.id,
    outcome,
    ...(rationale.trim() ? { rationale } : {}),
    ...(onBehalfOf ? { on_behalf_of: onBehalfOf } : {}),
    ...(conditional.some((o) => o.name === outcome) && condition.trim()
      ? { condition_text: condition.trim() }
      : {}),
    ...held.extra(outcome),
    ...asks.extra(outcome),
  });
  /** The body a press on `outcome` is confirmed for: the satisfying Outcome's has no reason. */
  const asked = (outcome: string) => body(outcome, outcome === primary?.name ? "" : reason);
  const previewOf = (b: Body<"decide"> | null | undefined) =>
    casePreviewOptions("decide", {
      project_id: theCase.project_id,
      case_id: theCase.id,
      ...(b ?? { requirement_id: requirement.id, outcome: "" }),
    });
  // Asked for at once, but on intent while it carries reasons.
  const primaryAsked =
    primary &&
    (held.overriding ? (intent?.outcome === primary.name ? intent : null) : asked(primary.name));
  const primaryPreview = useQuery({
    ...previewOf(primaryAsked),
    enabled: !!primaryAsked && online,
  });
  const otherPreview = useQuery({
    ...previewOf(intent),
    enabled: intent !== null && intent.outcome !== primary?.name && confirms() && online,
  });
  /** The line under `outcome`: its confirmation, or what it changes, for the body asked for. */
  const confirmation = (outcome: string) => {
    const { data, error } = askedFor(outcome) ?? {};
    if (data) return confirms(outcome) ? data.confirmation : data.difference.sentences.join(" ");
    // While files are missing, the explanation and adding a file say why.
    return error instanceof ApiError && !fileLeads ? error.message : "";
  };

  const error = command.error;
  const refusedAt = (code: string) =>
    error instanceof ApiError && error.refusal?.code === code ? error.refusal.message : undefined;
  const missingReason = refusedAt("rationale-required");
  const missingCondition = refusedAt("condition-required");
  const conflict = error instanceof ApiError && error.code === "conflict" ? error : undefined;

  /** The dry run for the body a press on `outcome` would send, once it was asked for. */
  const askedFor = (outcome: string) =>
    outcome === primary?.name
      ? previewFor(primaryPreview, primaryAsked, asked(outcome))
      : previewFor(otherPreview, intent, asked(outcome));
  const primaryLine = primary ? confirmation(primary.name) : "";
  const early = useEarlyPress();
  const choose = async (outcome: string) => {
    // Tier 4 is sent only while its confirmation shows; a press before asks.
    const ask = () => setIntent(asked(outcome));
    if (confirms(outcome) && awaitsConfirmation(askedFor(outcome), ask)) return early.mark(outcome);
    early.clear();
    setChosen(outcome);
    setSends((n) => n + 1);
    const result = await command.send(body(outcome, reason), { expectedVersion: theCase.version });
    setChosen(null);
    if (!result) return;
    unsentReason.clear();
    unsentAsks.clear();
    setCondition("");
    setIntent(null);
    onDecided(result);
  };

  // The conflict cleared, the reason kept, and focus on the drafted Outcome to press again.
  const reviewAgain = (outcome: string) => {
    command.reset();
    const shown = [...(buttons.current?.querySelectorAll("button") ?? [])];
    focusShown(shown.find((b) => b.textContent === outcome) ?? null);
  };

  const ids = {
    confirm: `${id}-confirm`,
    confirmOther: `${id}-confirm-other`,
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

  // The other Outcome intended, whose confirmation takes the line under the row; a refusal at a
  // field is said there, once.
  const other =
    confirms() && intent && intent.outcome !== primary?.name && !missingReason && !missingCondition
      ? intent.outcome
      : undefined;
  const intend = (o: Outcome) => () => setIntent(asked(o.name));
  const button = (o: Outcome) => (
    <CommandButton
      key={o.name}
      id={o === primary ? PRIMARY : undefined}
      variant={variantOf(o, o === primary && !fileLeads)}
      pending={chosen === o.name && command.isPending}
      disabled={offWhile(o, command.isPending, missing)}
      aria-describedby={
        [
          o === primary ? ids.confirm : confirms() && ids.confirmOther,
          o.rationaleRequired && ids.help,
          !online && ids.offline,
        ]
          .filter(Boolean)
          .join(" ") || undefined
      }
      onClick={() => void choose(o.name)}
      onFocus={intend(o)}
      onPointerEnter={intend(o)}
      touch
      className={cn(
        "h-9 max-md:w-full md:min-w-24",
        negative.has(o.effect) && "border-destructive/40 bg-transparent dark:bg-transparent",
      )}
    >
      {o.name}
    </CommandButton>
  );
  const reasonField = (
    <TextareaField
      id={ids.reason}
      label="Reason"
      description={requirement.reasonHelp}
      problem={missingReason}
      value={reason}
      onChange={(event) => {
        setReason(event.target.value);
        if (missingReason) command.reset();
      }}
      rows={2}
      alert
    />
  );
  const conditionField = hint !== undefined && (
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
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 1, 2, and 3 are heard from the decision's own buttons, which take focus.
    <div
      id={DECISION}
      className="flex flex-col gap-3"
      onKeyDown={(event) => {
        const index = digitOf(event);
        if (index === undefined || !buttons.current?.querySelectorAll("button")[index]) return;
        event.preventDefault();
        outcomeAt(index);
      }}
    >
      {onBehalfOf && (
        <p className="text-sm font-medium">
          Decide for <ActorName id={onBehalfOf} />
        </p>
      )}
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
        error.message !== primaryLine && <ErrorMessage error={error} />}
      <HeldChecks
        id={id}
        submit={held}
        problems={held.problemsOf([error, command.sent], [primaryPreview.error, primaryAsked])}
      />
      <OfflineNote id={ids.offline} />
      <p role="status" className="sr-only">
        {command.isPending ? "Sending" : ""}
      </p>
      <QuietNote
        quiet={quietReason}
        outcomes={outcomes}
        text={reason}
        problem={missingReason}
        fieldId={ids.reason}
      >
        {reasonField}
      </QuietNote>
      {conditionField}
      {rest.length > 0 && <ReturnAsks asks={asks} error={command.error} />}
      <div ref={buttons} className="flex flex-col gap-2 md:flex-row md:flex-wrap">
        {inRow(primary, rest).map(button)}
      </div>
      {/* The intended Outcome's confirmation keeps its line while it is read, so nothing moves. */}
      <div
        className={cn(
          "flex flex-col gap-2 text-sm text-pretty text-muted-foreground",
          primary && confirms(primary.name) ? "min-h-5" : "empty:hidden",
        )}
      >
        {primary && (
          <div id={ids.confirm} className={cn("flex flex-col gap-2", other && "sr-only")}>
            <PrimaryLine line={primaryLine} missing={missing} fileLeads={fileLeads} />
            {early.line(primary.name, askedFor(primary.name)?.data)}
            <Unattended sentences={askedFor(primary.name)?.data?.difference.unattended} />
          </div>
        )}
        {confirms() && (
          <div id={ids.confirmOther} className="flex flex-col gap-2 empty:hidden">
            {other && (
              <>
                {confirmation(other)}
                {early.line(other, askedFor(other)?.data)}
                <Unattended sentences={askedFor(other)?.data?.difference.unattended} />
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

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
