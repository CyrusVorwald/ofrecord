import { SubjectList, type SubjectListProps } from "./subject-list-view";
import { DecisionLine } from "./subject-rows";

/**
 * The Decisions list's page, its route's body, evidence opened among its Filter menu's fields: each
 * row opens its case on the decided requirement.
 */
export function DecisionsList(props: SubjectListProps) {
  return (
    <SubjectList
      {...props}
      operation="list-decisions"
      title="Decisions"
      noun={["decision", "decisions"]}
      row={(d) => ({
        label: `${d.outcome} on ${d.requirement_name}, Case ${d.case_number}`,
        content: <DecisionLine decision={d} />,
      })}
    />
  );
}
