import type { QueryFilter } from "@ofrecord/schemas/query";
import { useSubjectFields } from "@/lib/query-fields";
import type { SubjectSearch } from "@/lib/subject-search";
import type { Project } from "@/lib/tables";
import { SubjectListPage, useCaseRows, useSubjectList } from "./subject-list";
import { DecisionLine } from "./subject-rows";

/**
 * The Decisions list's page (docs/client/lists.md, Insights and the Decisions list; wave 6), its
 * route's body: the list read, the Filter menu's fields (evidence opened among them), and each row,
 * which opens its case on the decided requirement.
 */
export function DecisionsList({
  project,
  search,
  onFilter,
}: {
  project: Project;
  search: SubjectSearch;
  onFilter: (filter: QueryFilter | undefined) => void;
}) {
  const caseRow = useCaseRows(project);
  const query = useSubjectList("list-decisions", project.id, search);
  const fields = useSubjectFields(project.id, "decisions", true);
  return (
    <SubjectListPage
      project={project}
      title="Decisions"
      noun={["decision", "decisions"]}
      query={query}
      search={search}
      fields={fields}
      onFilter={onFilter}
      row={(d) =>
        caseRow(
          d,
          `${d.outcome} on ${d.requirement_name}, Case ${d.case_number}`,
          <DecisionLine decision={d} />,
        )
      }
    />
  );
}
