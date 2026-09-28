import type { Evaluation, RequirementEvaluation } from "@ofrecord/schemas";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link, useNavigate } from "@tanstack/react-router";
import { Overdue, RequirementStatusBadge, WaitingOnYou } from "@/components/status";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { REQUIREMENT_HEADING, requirementRowId } from "./requirement-detail";

/** The case's requirements; arrow keys move through them, and Enter opens one into the panel. */
export function RequirementList({ evaluation }: { evaluation: Evaluation }) {
  const navigate = useNavigate();
  const { requirements, waitingOnYou } = evaluation;
  const { itemProps } = useListNavigation(requirements.length, async (index) => {
    const requirement = requirements[index];
    if (!requirement) return;
    await navigate({ to: ".", search: (prev) => ({ ...prev, requirement: requirement.id }) });
    document.getElementById(REQUIREMENT_HEADING)?.focus();
  });
  return (
    <ul className="-mx-3 flex flex-col divide-y">
      {requirements.map((requirement, index) => (
        <li key={requirement.id}>
          <RequirementRow
            requirement={requirement}
            mine={waitingOnYou.includes(requirement.id)}
            {...itemProps(index)}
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
} & ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>) {
  const quiet = requirement.status === "not_applicable" || requirement.status === "withdrawn";
  return (
    <Link
      to="."
      search={(prev) => ({ ...prev, requirement: requirement.id })}
      id={requirementRowId(requirement.id)}
      {...props}
      className={cn(
        "flex flex-col gap-0.5 rounded-md px-3 py-2.5 text-sm outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset data-[status=active]:bg-muted",
        quiet && "text-muted-foreground",
      )}
    >
      <span className="flex items-center gap-2">
        <span className={cn("min-w-0 flex-1 truncate", !quiet && "font-medium")}>
          {requirement.name}
        </span>
        {mine && <WaitingOnYou />}
        {requirement.overdue && <Overdue />}
        <RequirementStatusBadge status={requirement.status} />
      </span>
      <span className="text-pretty text-muted-foreground">{requirement.explanation}</span>
    </Link>
  );
}
