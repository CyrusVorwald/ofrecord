import type { CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { SparklesIcon } from "lucide-react";
import { useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { useAsk, useAssistantAvailable } from "@/lib/assistant";
import type { CaseSearch } from "@/lib/case";

/**
 * "Draft my reason" (docs/client-architecture.md, The assistant), in the decision panel below the
 * conditions and the evidence: the reader chooses the Outcome, the assistant drafts only the reason,
 * citing the case, and it comes back as the reader's own Draft of the decision, which the panel
 * opens prefilled and labelled. "Drafting" until the server answers; the decision is still the
 * reader's to send, never sent for them (ADR 0013, section 4).
 */
export function DraftMyReason({
  detail,
  requirement,
}: {
  detail: CaseDetail;
  requirement: RequirementEvaluation;
}) {
  const available = useAssistantAvailable();
  const navigate = useNavigate();
  const router = useRouter();
  const ask = useAsk({ kind: "case", project_id: detail.case.project_id, case_id: detail.case.id });
  const [nothing, setNothing] = useState<string | null>(null);
  const allowed = detail.evaluation.actions.find(
    (a) => a.command === "decide" && a.requirementId === requirement.id && !a.onBehalfOf,
  )?.outcomes;
  // Not for an Outcome that cannot record while files are missing, as its button is off: drafting
  // its reason would only answer the refusal (clarity critique, requester).
  const blocked = requirement.evidence.missing.length > 0;
  const outcomes = requirement.outcomes.filter(
    (o) => allowed?.includes(o.name) && !(blocked && o.effect.startsWith("satisfies")),
  );
  if (!available || outcomes.length === 0) return null;
  const draft = (outcome: string) => {
    setNothing(null);
    // Where the reader asked from: the Draft opens there only if they are still there.
    const asked =
      router.state.location.pathname + JSON.stringify(withoutDraft(router.state.location.search));
    // Its answer is followed by its promise, not the call's callbacks: the Draft's own event can
    // reach the page first and put "Your draft" in this control's place, and a call's callbacks
    // never run once it has gone, so the panel would not open with the Draft.
    ask
      .mutateAsync({
        text: `Draft my reason for ${outcome}.`,
        task: "draft_reason",
        requirement_id: requirement.id,
        outcome,
      })
      .then((answered) => {
        const answer = answered.turns.at(-1);
        const made = answer?.drafts.find((d) => d.operation === "decide");
        if (!made) {
          const refused = answer?.work_log.find((e) => e.outcome === "refused");
          return setNothing(refused?.sentence ?? "The assistant drafted no reason.");
        }
        const here = router.state.location;
        if (here.pathname + JSON.stringify(withoutDraft(here.search)) !== asked) return;
        void navigate({
          to: ".",
          search: (prev: CaseSearch): CaseSearch => ({ ...prev, draft: made.id }),
        });
      })
      .catch(() => undefined);
  };
  return (
    <div className="flex flex-col gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={ask.isPending}
          render={
            <Button
              variant="ghost"
              size="sm"
              className="-ms-2 w-fit"
              aria-busy={ask.isPending || undefined}
              touch
            />
          }
        >
          <SparklesIcon aria-hidden />
          {ask.isPending ? "Drafting" : "Draft my reason"}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {outcomes.map((o) => (
            <DropdownMenuItem key={o.name} onClick={() => draft(o.name)}>
              For {o.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {ask.error && <ErrorMessage error={ask.error} />}
      {nothing && <p className="text-sm text-pretty text-muted-foreground">{nothing}</p>}
    </div>
  );
}

/** An address's search less the Draft it opened with, which a new Draft replaces. */
const withoutDraft = (search: object) => {
  const { draft: _draft, ...rest } = search as { draft?: unknown };
  return rest;
};
