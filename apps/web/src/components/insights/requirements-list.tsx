import { SubjectList, type SubjectListProps } from "./subject-list-view";
import { RequirementRow } from "./subject-rows";

/** The Requirements list's page, its route's body: each row opens its case on the requirement. */
export function RequirementsList(props: SubjectListProps) {
  return (
    <SubjectList
      {...props}
      operation="list-requirements"
      title="Steps"
      noun={["step", "steps"]}
      row={(r) => ({
        label: `${r.requirement_name} on Case ${r.case_number}`,
        content: <RequirementRow requirement={r} />,
      })}
    />
  );
}
