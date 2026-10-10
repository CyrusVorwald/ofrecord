import type { Evaluation, RequirementEvaluation } from "@ofrecord/schemas";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link, useNavigate } from "@tanstack/react-router";
import type { MouseEvent } from "react";
import { Overdue, RequirementStatusBadge, WaitingOnYou } from "@/components/status";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { rowTurn, takeTurn } from "./decide-control";
import { openRequirement, requirementRowId, requirementSearch } from "./requirement-detail";

/** A plain click, which the page handles itself, unlike one that opens a tab or a window. */
const plainClick = (event: MouseEvent) =>
  !event.defaultPrevented &&
  event.button === 0 &&
  !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);

/**
 * The case's requirements; arrow keys move through them, and Enter opens one into the panel with
 * focus on its name. A click on one the reader decides on opens it with focus on their turn, as the
 * palette and the header do.
 */
export function RequirementList({ evaluation }: { evaluation: Evaluation }) {
  const navigate = useNavigate();
  const { requirements, waitingOnYou } = evaluation;
  const { itemProps } = useListNavigation(
    requirements.map((r) => r.id),
    (id) => void openRequirement(navigate, id),
    false,
    { primary: true },
  );
  return (
    <ul className="-mx-3 flex flex-col divide-y">
      {requirements.map((requirement) => (
        <li key={requirement.id}>
          <RequirementRow
            requirement={requirement}
            mine={waitingOnYou.includes(requirement.id)}
            onClick={(event: MouseEvent) => {
              const turn = rowTurn(evaluation, requirement);
              if (!turn || !plainClick(event)) return;
              event.preventDefault();
              void takeTurn(navigate, turn);
            }}
            {...itemProps(requirement.id)}
          />
        </li>
      ))}
    </ul>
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
} & ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>) {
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
