import type { QueryFilter } from "@ofrecord/schemas/query";
import type { ReactNode } from "react";
import { useSubjectListFields } from "@/lib/query-fields";
import type { SubjectOperation, SubjectPage, SubjectSearch } from "@/lib/subject-search";
import type { Project } from "@/lib/tables";
import { SubjectListPage, useCaseRows, useSubjectList } from "./subject-list";

/** The subject each list's operation reads, whose fields its Filter menu offers. */
const subjectOf = {
  "list-requirements": "requirements",
  "list-decisions": "decisions",
} as const satisfies Record<SubjectOperation, string>;

/** What a page of the Requirements or Decisions list is given by its route. */
export interface SubjectListProps {
  project: Project;
  search: SubjectSearch;
  onFilter: (filter: QueryFilter | undefined) => void;
}

/**
 * The Requirements or the Decisions list's page, a route's body (docs/client/lists.md, Insights and
 * the Decisions list; wave 6): the list `operation` reads, the Filter menu's fields, and each row,
 * which opens its case on the requirement, named `label` and drawn as `content`.
 */
export function SubjectList<O extends SubjectOperation>({
  project,
  search,
  onFilter,
  operation,
  title,
  noun,
  row,
}: SubjectListProps & {
  operation: O;
  title: string;
  noun: [string, string];
  row: (item: SubjectPage<O>["items"][number]) => { label: string; content: ReactNode };
}) {
  const caseRow = useCaseRows(project);
  const query = useSubjectList(operation, project.id, search);
  const { fields, onReach } = useSubjectListFields(project.id, subjectOf[operation], search);
  return (
    <SubjectListPage<SubjectPage<O>>
      project={project}
      title={title}
      noun={noun}
      query={query}
      search={search}
      fields={fields}
      onFilter={onFilter}
      onReach={onReach}
      row={(item) => {
        const { label, content } = row(item);
        return caseRow(item, label, content);
      }}
    />
  );
}
