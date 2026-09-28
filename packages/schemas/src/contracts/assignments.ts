import { z } from "zod";
import { Evaluation } from "../evaluation.ts";
import { queryBoolean, rowId } from "../inputs.ts";
import { countedPage, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";
import { AssignmentRow, assignmentStatuses, CaseRow, EvidenceItem } from "./cases.ts";

/** The orders `list-assignments` offers: by creation, or by deadline with those without one last. */
export const assignmentSorts = ["created", "due"] as const;

/**
 * An Assignment as a list of them shows it, so a person can choose what to open first: what the
 * Requirement asks of them ("Decide on Approval."), from the engine; the case's two lead facts as
 * the case page shows them; when the assignment opened; and its deadline as its own sentence
 * while the Requirement is still to be worked.
 */
export const AssignmentListItem = AssignmentRow.extend({
  ask: z.string().nullable(),
  facts: z.array(z.object({ label: z.string(), text: z.string() })),
  since: z.string(),
  due_sentence: z.string().nullable(),
}).meta({ id: "AssignmentListItem" });
export type AssignmentListItem = z.infer<typeof AssignmentListItem>;

/** Assignment reads (docs/api-surface.md, Assignments and Decisions). */
export const listAssignments = contract({
  name: "list-assignments",
  group: "assignments",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/assignments",
  input: z.object({
    mine: queryBoolean,
    case_id: rowId.optional(),
    overdue: queryBoolean,
    status: z.enum(assignmentStatuses).optional(),
    sort: z.enum(assignmentSorts).default("created"),
    ...pageInput,
    // Each case on a page is read whole to say what it asks, so a page is at most 25.
    limit: z.coerce.number<number | string>().int().min(1).max(25).default(25),
  }),
  output: countedPage(AssignmentListItem),
  permissions: [],
  phase: 1,
  description:
    "Assignments: mine, by case, or overdue, by creation or by deadline, 25 at most to a page, the first page saying how many match. Each says what its requirement asks of the caller, the case's lead facts, when it opened, and when it is due. Mine includes the open assignments waiting on a role the caller holds in the case's project, unless the caller may not act on them, as when they already decided or a rule keeps them from deciding.",
});

export const getAssignment = contract({
  name: "get-assignment",
  group: "assignments",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/assignments/{assignment_id}",
  input: z.object({ assignment_id: rowId }),
  output: z.object({
    assignment: AssignmentRow,
    case: CaseRow,
    requirement: Evaluation.shape.requirements.element,
    evidence: z.array(EvidenceItem),
  }),
  permissions: ["project.read"],
  phase: 1,
  description:
    "One assignment: what the requirement needs, the evidence added toward it, who else must act, and the deadline.",
});

export const assignmentContracts = [listAssignments, getAssignment];
