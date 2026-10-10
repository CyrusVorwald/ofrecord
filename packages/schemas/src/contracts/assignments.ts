import { z } from "zod";
import { RequirementEvaluation } from "../evaluation.ts";
import { queryBoolean, rowId } from "../inputs.ts";
import { countedPage, limitUpTo, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";
import { ReturnedAsks } from "../return-asks.ts";
import { AssignmentRow, CaseRow, EvidenceItem } from "./cases.ts";

/** The orders `list-assignments` offers: by creation, or by deadline with those without one last. */
export const assignmentSorts = ["created", "due"] as const;

/**
 * An Assignment as a list of them shows it, so a person can choose what to open first: what the
 * Requirement asks of them ("Decide on Approval."), from the engine; the case's two lead facts as
 * the case page shows them; when the assignment opened; and its deadline as its own sentence
 * while the Requirement is still to be worked; whether it is due soon; and how many comments on the
 * case the caller has not read, so one row carries both what waits and what was said.
 */
export const AssignmentListItem = AssignmentRow.extend({
  ask: z.string().nullable(),
  facts: z.array(z.object({ label: z.string(), text: z.string() })),
  since: z.string(),
  due_sentence: z.string().nullable(),
  /** Open, not overdue, and due within 48 hours of now by the server's clock. */
  due_soon: z.boolean(),
  /** How many comments on the case the caller has not read: 0 unless they follow it. */
  unread_comments: z.int(),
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
    sort: z.enum(assignmentSorts).default("created"),
    ...pageInput,
    // Each case on a page is read whole to say what it asks, so a page is at most 25.
    limit: limitUpTo(25),
  }),
  output: countedPage(AssignmentListItem),
  permissions: [],
  description:
    "Assignments: mine, by case, or overdue, by creation or by deadline, 25 at most to a page, the first page saying how many match. Each says what its requirement asks of the caller, the case's lead facts, when it opened, when it is due and whether that is within 48 hours, and how many comments on the case the caller has not read. Mine includes the open assignments waiting on a role the caller holds in the case's project, unless the caller may not act on them, as when they already decided or a rule keeps them from deciding.",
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
    requirement: RequirementEvaluation,
    evidence: z.array(EvidenceItem),
    /**
     * The Checks a submission runs: the Requirement's own, then those of each document type it asks
     * for; empty for another kind of Requirement or while Checks are off (A).
     */
    checks: z.array(z.object({ check_id: z.string(), name: z.string() })),
    /** The engine's sentence: what the requester's submit is checked for; null when no Check runs. */
    checked_for: z.string().nullable(),
    /** The engine's line about a Check that may decide the Requirement; null when none applies (A). */
    check_note: z.string().nullable(),
    /** The asks of the Return that reopened the Requirement, with their standing; null when none (A). */
    returned_asks: ReturnedAsks.nullable(),
  }),
  permissions: ["project.read"],
  description:
    "One assignment: what the requirement needs, the evidence added toward it, the checks a submission runs, who else must act, and the deadline.",
});

export const assignmentContracts = [listAssignments, getAssignment];
