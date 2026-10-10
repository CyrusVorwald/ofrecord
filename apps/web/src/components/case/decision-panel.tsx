import type { CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { Alert, AlertDescription, AlertTitle } from "@ofrecord/ui/components/alert";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ActorName } from "@/components/actor-name";
import { CommandButton, OfflineNote } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { TextareaField, TextField } from "@/components/fields";
import { ApiError } from "@/lib/api";
import { awaitsConfirmation, casePreviewOptions, previewFor } from "@/lib/case";
import { type Body, useCommand } from "@/lib/command";
import { focusShown } from "@/lib/focus";
import { confirmsByShowing, useHeldSubmit } from "@/lib/held";
import { useOnline } from "@/lib/online";
import { useReturnAsks } from "@/lib/return-asks";
import { HeldChecks } from "./held-checks";
import { ReturnAsks } from "./return-asks";
import { Unattended } from "./route-command";

type Outcome = RequirementEvaluation["outcomes"][number];

export const DECISION = "decision";
/** Outcomes in the destructive colour, as status.tsx gives vetoed and rejected. */
const negative = new Set<string>(["rejects", "vetoes"]);

/** Puts focus on the decision's first control, for a reader who turns to decide. */
export const focusDecision = () =>
  focusShown(document.getElementById(DECISION)?.querySelector<HTMLElement>("button, textarea"));

/**
 * One decision, laid out as the emailed page: the satisfying Outcome alone, with the server's
 * confirmation under it, then the reason and the other Outcomes, so a person who types a reason
 * has Return and Reject under their hand. Another Outcome's confirmation is asked for when its
 * button gains focus or the pointer rests on it, with the reason as typed then, and so is the
 * satisfying Outcome's while it carries reasons to submit past a held Check; a confirmation shows
 * only for exactly the body its press sends.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function DecisionPanel({
  detail,
  requirement,
  fileLeads = false,
  onBehalfOf,
  onDecided,
}: {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
  /** Adding a file leads, so the satisfying Outcome is not the primary button. */
  fileLeads?: boolean;
  /** The delegator the reader decides for, under a delegation in force (2). */
  onBehalfOf?: string | undefined;
  onDecided: (result: CaseDetail) => void;
}) {
  const id = useId();
  const online = useOnline();
  const { case: row, evaluation } = detail;
  const command = useCommand("decide", { projectId: row.project_id, caseId: row.id });
  const [reason, setReason] = useState("");
  const [condition, setCondition] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  // The body a dry run was asked for on intent.
  const [intent, setIntent] = useState<Body<"decide"> | null>(null);

  const allowed = evaluation.actions.find(
    (a) =>
      a.command === "decide" && a.requirementId === requirement.id && a.onBehalfOf === onBehalfOf,
  )?.outcomes;
  const outcomes = requirement.outcomes.filter((o) => allowed?.includes(o.name));
  const primary = outcomes.find((o) => o.effect === "satisfies");
  const rest = outcomes.filter((o) => o !== primary);
  // The Outcomes that set a condition (2): their text goes with them alone, and the field reads the
  // hint of the one intended.
  const conditional = outcomes.filter((o) => o.conditionHint !== undefined);
  const hint = (conditional.find((o) => o.name === intent?.outcome) ?? conditional[0])
    ?.conditionHint;
  const held = useHeldSubmit(command.error, { satisfying: primary?.name });
  const confirms = (outcome?: string) => confirmsByShowing(requirement.kind, held, outcome);
  const asks = useReturnAsks({
    projectId: row.project_id,
    caseId: row.id,
    requirementId: requirement.id,
    returning: rest.filter((o) => o.effect === "returns").map((o) => o.name),
    intended: intent?.outcome,
    reason,
    enabled: detail.return_asks_setting !== null,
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
      project_id: row.project_id,
      case_id: row.id,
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
  const choose = async (outcome: string) => {
    // Tier 4 is sent only while its confirmation shows; a press before asks.
    const ask = () => setIntent(asked(outcome));
    if (confirms(outcome) && awaitsConfirmation(askedFor(outcome), ask)) return;
    setChosen(outcome);
    const result = await command.send(body(outcome, reason), { expectedVersion: row.version });
    setChosen(null);
    if (!result) return;
    setReason("");
    setCondition("");
    setIntent(null);
    onDecided(result);
  };

  const ids = {
    confirm: `${id}-confirm`,
    confirmOther: `${id}-confirm-other`,
    reason: `${id}-reason`,
    condition: `${id}-condition`,
    help: `${id}-reason-description`,
    offline: `${id}-offline`,
  };
  const button = (o: Outcome) => (
    <CommandButton
      key={o.name}
      variant={
        o === primary && !fileLeads ? "brand" : negative.has(o.effect) ? "destructive" : "outline"
      }
      pending={chosen === o.name && command.isPending}
      disabled={command.isPending}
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
      onFocus={() => (o !== primary || held.overriding) && setIntent(asked(o.name))}
      onPointerEnter={() => (o !== primary || held.overriding) && setIntent(asked(o.name))}
      touch
      className="h-9 w-full"
    >
      {o.name}
    </CommandButton>
  );
  const primaryBlock = primary && (
    <div className="flex flex-col gap-2">
      {button(primary)}
      {/* A decision's confirmation keeps its line while it is read, so the buttons do not move. */}
      <div
        id={ids.confirm}
        className={`flex flex-col gap-2 text-sm text-pretty text-muted-foreground ${confirms(primary.name) ? "min-h-5" : "empty:hidden"}`}
      >
        {primaryLine}
        <Unattended sentences={askedFor(primary.name)?.data?.difference.unattended} />
      </div>
    </div>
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
      rows={3}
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
    <div id={DECISION} className="flex flex-col gap-3">
      {onBehalfOf && (
        <p className="text-sm font-medium">
          Decide for <ActorName id={onBehalfOf} />
        </p>
      )}
      {conflict ? (
        <Alert role="status">
          <AlertTitle>{conflict.message}</AlertTitle>
          <AlertDescription>
            {conflict.changes?.map((sentence) => (
              <p key={sentence}>{sentence}</p>
            ))}
          </AlertDescription>
        </Alert>
      ) : (
        error &&
        !missingReason &&
        !missingCondition &&
        error.message !== primaryLine && <ErrorMessage error={error} />
      )}
      <HeldChecks
        id={id}
        submit={held}
        problems={held.problemsOf([error, command.sent], [primaryPreview.error, primaryAsked])}
      />
      <OfflineNote id={ids.offline} />
      <p role="status" className="sr-only">
        {command.isPending ? "Sending" : ""}
      </p>
      {rest.length ? (
        <>
          {primaryBlock}
          <div className="mt-3 flex flex-col gap-3 border-t pt-6">
            {reasonField}
            {conditionField}
            <ReturnAsks asks={asks} error={command.error} />
            <div className="mt-1 flex flex-col gap-2">{rest.map(button)}</div>
            {confirms() && (
              <div
                id={ids.confirmOther}
                className="flex min-h-5 flex-col gap-2 text-sm text-pretty text-muted-foreground"
              >
                {/* A refusal at the field is said there, once. */}
                {!missingReason &&
                  !missingCondition &&
                  intent &&
                  intent.outcome !== primary?.name && (
                    <>
                      {confirmation(intent.outcome)}
                      <Unattended
                        sentences={askedFor(intent.outcome)?.data?.difference.unattended}
                      />
                    </>
                  )}
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          {reasonField}
          {primaryBlock}
        </>
      )}
    </div>
  );
}
