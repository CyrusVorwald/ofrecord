import type { QueryFilter } from "@ofrecord/schemas/query";
import { useSubjectFields } from "@/lib/query-fields";
import type { SubjectSearch } from "@/lib/subject-search";
import type { Project } from "@/lib/tables";
import { SubjectListPage, useCaseRows, useSubjectList } from "./subject-list";
import { RequirementRow } from "./subject-rows";

/**
 * The Requirements list's page (docs/client/lists.md, Insights and the Decisions list; wave 6), its
 * route's body: the list read, the Filter menu's fields, and each row, which opens its case on the
 * requirement.
 */
export function RequirementsList({
  project,
  search,
  onFilter,
}: {
  project: Project;
  search: SubjectSearch;
  onFilter: (filter: QueryFilter | undefined) => void;
}) {
  const caseRow = useCaseRows(project);
  const query = useSubjectList("list-requirements", project.id, search);
  const fields = useSubjectFields(project.id, "requirements", true);
  return (
    <SubjectListPage
      project={project}
      title="Steps"
      noun={["step", "steps"]}
      query={query}
      search={search}
      fields={fields}
      onFilter={onFilter}
      row={(r) =>
        caseRow(
          r,
          `${r.requirement_name} on Case ${r.case_number}`,
          <RequirementRow requirement={r} />,
        )
      }
    />
  );
}
