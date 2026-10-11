import { cn } from "@ofrecord/ui/lib/utils";
import type { ProjectKey } from "@/lib/project-key";

/**
 * A case's number, "Case 8", led by its Project's key when the reader sees several Projects, as
 * Linear leads an issue's number with its team's key ("DX-34"): muted, so it is as quiet as
 * Linear's, with the Project's name as its tooltip. A screen reader hears the number and then the
 * Project's name, "Case 8 in Purchasing", and not the key.
 */
export function CaseNumber({
  number,
  project,
  className,
}: {
  number: number;
  project: ProjectKey | undefined;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex shrink-0 items-baseline gap-1.5 tabular-nums", className)}>
      {project && (
        <span aria-hidden title={project.name} className="font-normal text-muted-foreground">
          {project.key}
        </span>
      )}
      <span>Case {number}</span>
      {project && <span className="sr-only"> in {project.name}</span>}
    </span>
  );
}

/** A case's number as words, for a label: "Case 8", or "Case 8 in Purchasing" among several. */
export const caseLabel = (number: number, project: ProjectKey | undefined) =>
  project ? `Case ${number} in ${project.name}` : `Case ${number}`;
