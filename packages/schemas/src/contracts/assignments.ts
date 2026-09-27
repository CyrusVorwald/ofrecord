import { z } from "zod";
import { Evaluation } from "../evaluation.ts";
import { queryBoolean, rowId } from "../inputs.ts";
import { page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";
import { AssignmentRow, assignmentStatuses, CaseRow, EvidenceItem } from "./cases.ts";

/** The orders `list-assignments` offers: by creation, or by deadline with those without one last. */
export const assignmentSorts = ["created", "due"] as const;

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
  }),
  output: page(AssignmentRow),
  permissions: [],
  phase: 1,
  description:
    "Assignments: mine, by case, or overdue, by creation or by deadline. Mine includes the open assignments waiting on a role the caller holds in the case's project, unless the caller may not act on them, as when they already decided or a rule keeps them from deciding.",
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
