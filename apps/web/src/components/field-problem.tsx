import { FieldError } from "@ofrecord/ui/components/field";

/** A field's problem, tied to its control: focus on the control reads it out, or `alert` at once. */
export function FieldProblem(p: { id: string; problem: string | undefined; alert?: boolean }) {
  return p.problem ? (
    <FieldError id={`${p.id}-error`} role={p.alert ? "alert" : "none"}>
      {p.problem}
    </FieldError>
  ) : null;
}
