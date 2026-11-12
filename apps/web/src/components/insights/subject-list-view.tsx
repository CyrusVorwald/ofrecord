import {
  conditionsOf,
  evidenceStates,
  evidenceWords,
  type QueryFilter,
  timelinessValues,
  timelinessWords,
} from "@ofrecord/schemas/query";
import { type ReactNode, useState } from "react";
import { requirementStatusLabels } from "@/lib/format";
import { fieldOf, type ListField, useProcessDefinitions } from "@/lib/query-fields";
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

/**
 * The fields the Decisions and Requirements lists filter by (wave 7, CL-6), each a built-in field of
 * the subject with its values where they are a closed set: the requirements of the Project's
 * processes by name, a status, a timeliness, how evidence was opened, and the processes; a person
 * opens its own editor. Read while `enabled`.
 */
function useSubjectFields(
  projectId: string,
  subject: "requirements" | "decisions",
  enabled: boolean,
): ListField[] {
  const { processes, definitions } = useProcessDefinitions(projectId, enabled);
  const requirements = new Map<string, string>();
  for (const d of definitions)
    for (const r of d.requirements) if (!requirements.has(r.id)) requirements.set(r.id, r.name);
  const field = (key: string, options?: { id: string; label: string }[]): ListField => ({
    ...fieldOf(subject, key),
    ...(options ? { options } : {}),
  });
  const shared = {
    requirement: field(
      "requirement",
      [...requirements].map(([id, label]) => ({ id, label })),
    ),
    process: field(
      "process",
      processes.map((p) => ({ id: p.id, label: p.name })),
    ),
  };
  return subject === "requirements"
    ? [
        shared.requirement,
        field(
          "status",
          Object.entries(requirementStatusLabels).map(([id, label]) => ({ id, label })),
        ),
        field(
          "timeliness",
          timelinessValues.map((id) => ({ id, label: timelinessWords[id] })),
        ),
        field("waiting_on"),
        shared.process,
      ]
    : [
        shared.requirement,
        field(
          "evidence",
          evidenceStates.map((id) => ({ id, label: evidenceWords[id] })),
        ),
        field("decided_by"),
        shared.process,
      ];
}

/**
 * The Filter menu's fields for a subject's list, whose requirement and process values read every
 * process's definition: read once the Filter control is reached for (`onReach`), or at once when the
 * address's filter names a requirement or a process, so its chip can name it.
 */
function useSubjectListFields(
  projectId: string,
  subject: "requirements" | "decisions",
  search: SubjectSearch,
) {
  const [reached, setReached] = useState(false);
  const named =
    search.filter !== undefined &&
    conditionsOf(search.filter).some((c) => c.field === "requirement" || c.field === "process");
  const fields = useSubjectFields(projectId, subject, reached || named);
  return { fields, onReach: () => setReached(true) };
}
