/**
 * User-facing Process definition (brief §2). This is what the editor and
 * `draft-process` produce and what a process_version stores in `definition`.
 * Engine concepts (places/transitions/markings) never appear here.
 */

export type StepKind = "decision" | "task" | "intake";

export interface Outcome {
  /** Named decision, e.g. "Approve", "Return", "Reject" */
  name: string;
  /** Target step id, or "END" for the terminal state */
  to: string | "END";
}

export interface StepRules {
  /** Who may complete: role name, member ids, party attribute path, or agent id.
   *  Evaluated at runtime as a guard; not needed for structural verification. */
  eligible?: unknown;
  /** Evidence/form requirements; runtime guard. */
  requires?: unknown;
  /** Separation of duties: completer must differ from completers of these steps. */
  distinctFrom?: string[];
  /** Deadline in hours; compiles to a timer (Phase 1: stored, not verified). */
  deadlineHours?: number;
}

export interface Step {
  id: string;
  name: string;
  kind: StepKind;
  /** If true, no path may reach END without this step having fired. */
  mandatory?: boolean;
  /** How multiple incoming branches are treated:
   *  "any" (default) — any one incoming branch activates the step (merge);
   *  "all" — every incoming branch must arrive before the step activates (join). */
  join?: "any" | "all";
  /** Named outcomes. A step with one outcome is a plain task; several = a decision.
   *  An outcome may target multiple steps (AND-split: all targets activate). */
  outcomes: Array<Outcome | { name: string; to: Array<string> }>;
  rules?: StepRules;
}

export interface ProcessDefinition {
  name: string;
  /** Step ids that activate when a Case starts (usually one intake step). */
  start: string[];
  steps: Step[];
}
