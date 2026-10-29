import type { CaseDetail, RequirementEvaluation } from "@ofrecord/schemas";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import type { MouseEvent } from "react";
import { ErrorMessage } from "@/components/error-message";
import { copyLinkAction, RowMenu } from "@/components/row-menu";
import { Overdue, RequirementStatusBadge, WaitingOnYou } from "@/components/status";
import { useListNavigation } from "@/hooks/use-list-navigation";
import type { Action } from "@/lib/actions";
import { openAct, requirementRowId } from "@/lib/case";
import { useOnline } from "@/lib/online";
import { requirementOwner } from "@/lib/owner";
import { useSession } from "@/lib/session";
import { claimAction, useClaim } from "./claim-button";
import { rowTurn } from "./decide-control";
import { offeredActs } from "./requirement-actions";
import { openRequirement, requirementSearch } from "./requirement-detail";

/** A plain click, which the page handles itself, unlike one that opens a tab or a window. */
const plainClick = (event: MouseEvent) =>
  !event.defaultPrevented &&
  event.button === 0 &&
  !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);

/**
 * The case's requirements; arrow keys move through them, and Enter opens one into the panel with
 * focus on its name. A click on one the reader decides on opens it with focus on its name too, never
 * on the decision, so a press after it decides nothing; D goes to the decision. A right press, or Shift with F10 on the current row, opens its menu:
 * open it, take or release it, decide on it, or copy its link.
 */
export function RequirementList({ detail }: { detail: CaseDetail }) {
  const navigate = useNavigate();
  const { requirements, waitingOnYou } = detail.evaluation;
  const { itemProps } = useListNavigation(
    requirements.map((r) => r.id),
    (id) => void openRequirement(navigate, id),
    false,
    { primary: true },
  );
  return (
    <ul className="-mx-3 flex flex-col divide-y">
      {requirements.map((requirement) => (
        <RequirementItem
          key={requirement.id}
          detail={detail}
          requirement={requirement}
          mine={waitingOnYou.includes(requirement.id)}
          {...itemProps(requirement.id)}
        />
      ))}
    </ul>
  );
}

type ItemProps = ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;

/** A requirement's row in its menu, which takes and releases on one press as t does (2). */
function RequirementItem({
  detail,
  requirement,
  mine,
  ...item
}: { detail: CaseDetail; requirement: RequirementEvaluation; mine: boolean } & ItemProps) {
  const navigate = useNavigate();
  const router = useRouter();
  const online = useOnline();
  const { evaluation } = detail;
  const claim = useClaim(
    { projectId: detail.case.project_id, caseId: detail.case.id, requirementId: requirement.id },
    () => {},
  );
  const owner = requirementOwner(detail, requirement, useSession().actor.id)?.action;
  const turn = rowTurn(evaluation, requirement, navigate);
  const rowId = requirementRowId(requirement.id);
  const actions: Action[] = [
    {
      id: "open",
      label: "Open",
      scope: "row",
      kind: "navigate",
      run: () => openRequirement(navigate, requirement.id),
    },
    ...(turn ? [{ ...turn, scope: "row" as const }] : []),
    ...(owner
      ? [claimAction(owner, claim, "row", () => document.getElementById(rowId), online)]
      : []),
    // Reassign where the engine offers it, so a requirement no one can act on has its way out here.
    ...(offeredActs(detail, requirement.id).some((item) => item.act === "reassign")
      ? [
          {
            id: "reassign",
            label: "Reassign",
            scope: "row" as const,
            kind: "focus" as const,
            run: () => openAct(navigate, "reassign", requirement.id),
          },
        ]
      : []),
    copyLinkAction(
      router.buildLocation({ to: ".", search: requirementSearch(requirement.id) }).href,
      requirement.name,
    ),
  ];
  return (
    <RowMenu label={requirement.name} actions={actions} render={<li />}>
      <RequirementRow
        requirement={requirement}
        mine={mine}
        onClick={(event: MouseEvent) => {
          if (!turn || !plainClick(event)) return;
          event.preventDefault();
          // Its name takes focus, never the decision, so a press after the click decides nothing.
          void openRequirement(navigate, requirement.id);
        }}
        {...item}
      />
      {claim.error && <ErrorMessage error={claim.error} />}
    </RowMenu>
  );
}

function RequirementRow({
  requirement,
  mine,
  ...props
}: {
  requirement: RequirementEvaluation;
  mine: boolean;
  onClick: (event: MouseEvent) => void;
} & ItemProps) {
  const quiet = requirement.status === "not_applicable" || requirement.status === "withdrawn";
  return (
    <Link
      to="."
      search={requirementSearch(requirement.id)}
      id={requirementRowId(requirement.id)}
      {...props}
      className={cn(
        "flex flex-col gap-0.5 rounded-md px-3 py-2.5 text-sm outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset data-[status=active]:bg-muted data-[active]:bg-muted",
        quiet && "text-muted-foreground",
      )}
    >
      <span className="flex items-center gap-2">
        <span className={cn("min-w-0 flex-1 text-pretty", !quiet && "font-medium")}>
          {requirement.name}
        </span>
        {mine && <WaitingOnYou />}
        {requirement.overdue && <Overdue />}
        {/* Waiting on you says it is open, and the badge would be lost on the open row. */}
        {!mine && <RequirementStatusBadge status={requirement.status} />}
      </span>
      <span className="text-pretty text-muted-foreground">{requirement.explanation}</span>
    </Link>
  );
}
