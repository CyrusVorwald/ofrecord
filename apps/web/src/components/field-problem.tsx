import { FieldError } from "@ofrecord/ui/components/field";

/** A field's problem, tied to its control: focus on the control reads it out. */
export function FieldProblem({ id, problem }: { id: string; problem: string | undefined }) {
  return problem ? (
    <FieldError id={`${id}-error`} role="none">
      {problem}
    </FieldError>
  ) : null;
}
