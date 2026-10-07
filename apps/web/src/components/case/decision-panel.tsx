import type { CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { Alert, AlertDescription, AlertTitle } from "@ofrecord/ui/components/alert";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { CommandButton, OFFLINE_REASON } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { TextareaField } from "@/components/fields";
import { ApiError } from "@/lib/api";
import { awaitsConfirmation, casePreviewOptions, type Preview } from "@/lib/case";
import { useCommand } from "@/lib/command";
import { focusShown } from "@/lib/focus";
import { useOnline } from "@/lib/online";
import { Unattended } from "./route-command";

type Outcome = RequirementEvaluation["outcomes"][number];

const DECISION = "decision";

/** Puts focus on the decision's first control, for a reader who turns to decide. */
export const focusDecision = () =>
  focusShown(document.getElementById(DECISION)?.querySelector<HTMLElement>("button, textarea"));

/**
 * One decision, laid out as the emailed page: the satisfying Outcome alone, with the server's
 * confirmation under it, then the reason and the other Outcomes, so a person who types a reason
 * has Return and Reject under their hand. Another Outcome's confirmation is asked for when its
 * button gains focus or the pointer rests on it, with the reason as typed then.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function DecisionPanel({
  detail,
  requirement,
  fileLeads = false,
  onDecided,
}: {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
  /** Adding a file leads, so the satisfying Outcome is not the primary button. */
  fileLeads?: boolean;
  onDecided: (result: CaseDetail) => void;
}) {
  const id = useId();
  const online = useOnline();
  const { case: row, evaluation } = detail;
  const command = useCommand("decide", { projectId: row.project_id, caseId: row.id });
  const [reason, setReason] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [intent, setIntent] = useState<{ outcome: string; rationale: string } | null>(null);
  const judgement = requirement.kind === "review" || requirement.kind === "approval";

  const allowed = evaluation.actions.find(
    (a) => a.command === "decide" && a.requirementId === requirement.id,
  )?.outcomes;
  const outcomes = requirement.outcomes.filter((o) => allowed?.includes(o.name));
  const primary = outcomes.find((o) => o.effect === "satisfies");
  const rest = outcomes.filter((o) => o !== primary);

  const body = (outcome: string, rationale: string) => ({
    requirement_id: requirement.id,
    outcome,
    ...(rationale.trim() ? { rationale } : {}),
  });
  const previewOf = (outcome: string, rationale: string) =>
    casePreviewOptions("decide", {
      project_id: row.project_id,
      case_id: row.id,
      ...body(outcome, rationale),
    });
  const primaryPreview = useQuery({
    ...previewOf(primary?.name ?? "", ""),
    enabled: primary !== undefined && online,
  });
  const otherPreview = useQuery({
    ...previewOf(intent?.outcome ?? "", intent?.rationale ?? ""),
    enabled: intent !== null && judgement && online,
  });
  const confirmation = ({ data, error }: { data: Preview | undefined; error: unknown }) =>
    data
      ? judgement
        ? data.confirmation
        : data.difference.sentences.join(" ")
      : // While files are missing, the explanation and adding a file say why.
        error instanceof ApiError && !fileLeads
        ? error.message
        : "";

  const error = command.error;
  const missingReason =
    error instanceof ApiError && error.refusal?.code === "rationale-required"
      ? error.refusal.message
      : undefined;
  const conflict = error instanceof ApiError && error.code === "conflict" ? error : undefined;

  /** The dry run for the body a press on `outcome` would send, once it was asked for. */
  const askedFor = (outcome: string) =>
    outcome === primary?.name
      ? primaryPreview
      : intent?.outcome === outcome && intent.rationale === reason
        ? otherPreview
        : undefined;
  const choose = async (outcome: string) => {
    // A review or approval (tier 4) is sent only while its confirmation shows; a press before asks.
    const ask = () => setIntent({ outcome, rationale: reason });
    if (judgement && awaitsConfirmation(askedFor(outcome), ask)) return;
    setChosen(outcome);
    const result = await command.send(body(outcome, reason), { expectedVersion: row.version });
    setChosen(null);
    if (!result) return;
    setReason("");
    setIntent(null);
    onDecided(result);
  };

  const ids = {
    confirm: `${id}-confirm`,
    confirmOther: `${id}-confirm-other`,
    reason: `${id}-reason`,
    help: `${id}-reason-description`,
    offline: `${id}-offline`,
  };
  const button = (o: Outcome) => (
    <CommandButton
      key={o.name}
      variant={
        o === primary && !fileLeads ? "default" : o.effect === "rejects" ? "destructive" : "outline"
      }
      pending={chosen === o.name && command.isPending}
      disabled={command.isPending}
      aria-describedby={
        [
          o === primary ? ids.confirm : judgement && ids.confirmOther,
          o.rationaleRequired && ids.help,
          !online && ids.offline,
        ]
          .filter(Boolean)
          .join(" ") || undefined
      }
      onClick={() => void choose(o.name)}
      onFocus={() => o !== primary && setIntent({ outcome: o.name, rationale: reason })}
      onPointerEnter={() => o !== primary && setIntent({ outcome: o.name, rationale: reason })}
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
        className={`flex flex-col gap-2 text-sm text-pretty text-muted-foreground ${judgement ? "min-h-5" : "empty:hidden"}`}
      >
        {confirmation(primaryPreview)}
        <Unattended sentences={primaryPreview.data?.difference.unattended} />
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

  return (
    <div id={DECISION} className="flex flex-col gap-3">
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
        error.message !== confirmation(primaryPreview) && <ErrorMessage error={error} />
      )}
      {!online && (
        <p id={ids.offline} className="text-sm text-muted-foreground">
          {OFFLINE_REASON}
        </p>
      )}
      <p role="status" className="sr-only">
        {command.isPending ? "Sending" : ""}
      </p>
      {rest.length ? (
        <>
          {primaryBlock}
          <div className="mt-3 flex flex-col gap-3 border-t pt-6">
            {reasonField}
            <div className="mt-1 flex flex-col gap-2">{rest.map(button)}</div>
            {judgement && (
              <div
                id={ids.confirmOther}
                className="flex min-h-5 flex-col gap-2 text-sm text-pretty text-muted-foreground"
              >
                {/* A refusal at the field is said there, once. */}
                {!missingReason && intent?.rationale === reason && (
                  <>
                    {confirmation(otherPreview)}
                    <Unattended sentences={otherPreview.data?.difference.unattended} />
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
