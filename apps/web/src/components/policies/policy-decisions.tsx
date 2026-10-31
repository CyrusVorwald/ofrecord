import type { QueryFilter } from "@ofrecord/schemas/query";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { requirementSearch } from "@/components/case/requirement-detail";
import { Pending } from "@/components/error-message";
import { rowClasses } from "@/components/insights/subject-list";
import { DecisionLine } from "@/components/insights/subject-rows";
import { Section } from "@/components/section";
import { textLink } from "@/components/tab-link";
import { apiFetch } from "@/lib/api";
import { keys } from "@/lib/keys";
import { useHeld } from "@/lib/pending";
import type { Project } from "@/lib/tables";

/** How many of the latest decisions the section lists before its link to them all. */
const SHOWN = 10;

/** The decisions made under one policy version: the case query's own field (AU-9). */
const underVersion = (versionId: string): QueryFilter => ({
  field: "policy_version",
  op: "any_of",
  value: [versionId],
});

/**
 * "Decisions under this version" (wave 7, AU-9), as Ramp's history keeps the rule each decision
 * ran under: how many decisions on the project's cases were made while this version was in force
 * and cited, the latest ten as the Decisions list's rows, each opening its case on the requirement
 * decided, and "All 39 decisions" opening the Decisions list filtered to the version.
 */
export function PolicyDecisions({ project, versionId }: { project: Project; versionId: string }) {
  const input = { project_id: project.id, filter: underVersion(versionId), limit: SHOWN };
  const read = useQuery({
    queryKey: keys.subjectList(project.id, "list-decisions", input),
    queryFn: ({ signal }) => apiFetch("list-decisions", input, { signal }),
  });
  const total = read.data?.total ?? 0;
  const held = useHeld(read.data);
  return (
    <Section
      title="Decisions under this version"
      actions={
        total > 0 && <span className="text-xs text-muted-foreground tabular-nums">{total}</span>
      }
    >
      {!held ? (
        <Pending error={read.error} what="decisions under this version" text />
      ) : total === 0 ? (
        <p className="text-muted-foreground">
          No decision in this project has been made under this version yet.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          <ul aria-label="Decisions under this version" className="flex flex-col divide-y">
            {held.items.map((d) => (
              <li key={d.id} className="flex">
                <Link
                  to="/projects/$projectSlug/cases/$caseId"
                  params={{ projectSlug: project.slug, caseId: d.case_id }}
                  search={requirementSearch(d.requirement_id)({})}
                  className={cn(rowClasses, "-mx-2 w-full px-2")}
                >
                  <DecisionLine decision={d} />
                </Link>
              </li>
            ))}
          </ul>
          <Link
            to="/projects/$projectSlug/decisions"
            params={{ projectSlug: project.slug }}
            search={{ filter: underVersion(versionId) }}
            className={cn(textLink, "self-start text-sm")}
          >
            {total > held.items.length ? `All ${total} decisions` : "Open in Decisions"}
          </Link>
        </div>
      )}
    </Section>
  );
}
