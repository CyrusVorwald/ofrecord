import { z } from "zod";
import { RequirementEvaluation } from "../evaluation.ts";
import { idOf, instant, optionalInstant, queryBoolean, rowId } from "../inputs.ts";
import { delegableKinds, delegationStandings } from "../lists.ts";
import { countedPage, limitUpTo, page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";
import { ReturnedAsks } from "../return-asks.ts";
import { AssignmentRow, CaseRow, EvidenceItem } from "./cases.ts";

/** The orders `list-assignments` offers: by creation, or by deadline with those without one last. */
export const assignmentSorts = ["created", "due"] as const;

/**
 * Which of the caller's snoozed assignments `list-assignments` lists: none of them, only them, or
 * both. A snoozed assignment is one the caller snoozed until a time still to come and that is not
 * overdue; one that falls overdue is listed as any other (principle 2).
 */
export const snoozedFilters = ["exclude", "only", "include"] as const;

/**
 * An Assignment as a list of them shows it, so a person can choose what to open first: what the
 * Requirement asks of them ("Decide on Approval."), from the engine; the case's two lead facts as
 * the case page shows them; when the assignment opened; its deadline as its own sentence while
 * the Requirement is still to be worked; whether it is due soon; how many comments on the case the
 * caller has not read, so one row carries both what waits and what was said; whether the caller
 * may take it from its pool with `claim-assignment`; and who took it from its pool (2).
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
  claimable: z.boolean(),
  /** The member who took it from its pool (2), the caller or a delegator; null when no one did. */
  claimed_by: z.string().nullable(),
  /**
   * In the caller's own list, the delegator whose Assignment the caller may decide for them under a
   * delegation in force (2); null on the caller's own.
   */
  on_behalf_of: z.string().nullable(),
  /** Until when the caller snoozed it, while that hides it from their My work; else null. */
  snoozed_until: z.string().nullable(),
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
    /** The caller's snoozed assignments: left out of `mine` unless named, else included. */
    snoozed: z.enum(snoozedFilters).optional(),
    ...pageInput,
    // Each case on a page is read whole to say what it asks, so a page is at most 25.
    limit: limitUpTo(25),
  }),
  output: countedPage(AssignmentListItem),
  permissions: [],
  description:
    "Assignments: mine, by case, or overdue, by creation or by deadline, 25 at most to a page, the first page saying how many match. Each says what its requirement asks of the caller, the case's lead facts, when it opened, when it is due and whether that is within 48 hours, and how many comments on the case the caller has not read, whether the caller may take it from its pool, who took it, and until when the caller snoozed it. Mine leaves out the assignments the caller snoozed until a time still to come, unless `snoozed` asks for them, and lists one again the moment it is overdue. Mine includes the open assignments waiting on a role the caller holds in the case's project, unless the caller may not act on them, as when they already decided or a rule keeps them from deciding, and those waiting on a member whose delegation to the caller is in force, each saying whose it is.",
});

/** A snooze as the caller set it (docs/api-surface.md, Assignments and Decisions). */
export const AssignmentSnooze = z
  .object({
    assignment_id: z.string(),
    /** Until when it is hidden from the caller's My work; null once unsnoozed. */
    snoozed_until: z.string().nullable(),
    /** The time asked was past the deadline, so it shows again at the deadline instead. */
    at_deadline: z.boolean(),
  })
  .meta({ id: "AssignmentSnooze" });
export type AssignmentSnooze = z.infer<typeof AssignmentSnooze>;

/**
 * A snooze is the caller's own and changes no case: like Linear's and Superhuman's, it hides one
 * row of their My work until a time. Nothing is silently overdue (principle 2), so it never hides
 * an assignment past its deadline.
 */
export const snoozeAssignment = contract({
  name: "snooze-assignment",
  group: "assignments",
  kind: "write",
  tier: 1,
  method: "POST",
  path: "/assignments/{assignment_id}/snooze",
  input: z.object({ assignment_id: rowId, until: instant }),
  output: AssignmentSnooze,
  permissions: ["project.read"],
  // A snooze is the caller's own and changes no record.
  archived: "allowed",
  description:
    "Hides an open assignment waiting on the caller from their own list until a time to come; snoozing it again moves the time. A time past the assignment's deadline is moved to the deadline, and one that is overdue cannot be snoozed: it shows again the moment it is overdue. No one else's list changes.",
});

export const unsnoozeAssignment = contract({
  name: "unsnooze-assignment",
  group: "assignments",
  kind: "write",
  tier: 1,
  method: "POST",
  path: "/assignments/{assignment_id}/unsnooze",
  input: z.object({ assignment_id: rowId }),
  output: AssignmentSnooze,
  permissions: ["project.read"],
  archived: "allowed",
  description:
    "Shows a snoozed assignment in the caller's own list again now. One not snoozed is left as it is.",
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

/**
 * A delegation (2; docs/api-surface.md, Assignments and Decisions): in one project, a member lets
 * another decide requirements of some kinds for them for a period. `text` says it as the reader
 * reads it, and `standing` where it stands now.
 */
export const DelegationRow = z
  .object({
    id: z.string(),
    project_id: z.string(),
    from_actor_id: z.string(),
    to_actor_id: z.string(),
    requirement_kinds: z.array(z.enum(delegableKinds)),
    starts_at: z.string(),
    ends_at: z.string(),
    revoked_at: z.string().nullable(),
    standing: z.enum(delegationStandings),
    text: z.string(),
    /** Whether the caller may revoke it: its delegator, or whoever manages the project's assignments, while it holds or waits to. */
    may_revoke: z.boolean(),
  })
  .meta({ id: "DelegationRow" });
export type DelegationRow = z.infer<typeof DelegationRow>;

export const listDelegations = contract({
  name: "list-delegations",
  group: "assignments",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/delegations",
  input: z.object({ project_id: rowId.optional(), ...pageInput }),
  output: page(DelegationRow),
  permissions: [],
  description:
    "Delegations: those the caller made or holds, and every one of a project where the caller manages assignments, in one project when named, in the order they were made.",
});

export const delegate = contract({
  name: "delegate",
  group: "assignments",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/delegations",
  input: z.object({
    project_id: rowId,
    /** The delegator: the caller when absent; another member only for whoever manages assignments. */
    from_actor_id: rowId.optional(),
    to_actor_id: idOf("Choose a member."),
    requirement_kinds: z
      .array(z.enum(delegableKinds, { error: "Choose review, approval, or submission." }), {
        error: "Choose at least one kind of requirement.",
      })
      .min(1, "Choose at least one kind of requirement."),
    /** When it starts; now when absent or earlier. */
    starts_at: optionalInstant,
    /** When it stops holding: the next midnight UTC after the last day it holds, within five years. */
    ends_at: z.iso
      .datetime({ offset: true, error: "Choose when it ends." })
      .transform((d) => new Date(d)),
  }),
  output: DelegationRow,
  status: 201,
  permissions: ["project.assignments.complete"],
  confirmation: "Delegate these decisions.",
  errors: ["delegate-not-permitted", "project-archived"],
  description:
    "Lets another member decide requirements of the kinds named for the delegator, in one project, until `ends_at`. The delegate must read every case of the project and complete assignments there. It creates no assignment: the delegate's own list shows the delegator's open assignments.",
});

export const revokeDelegation = contract({
  name: "revoke-delegation",
  group: "assignments",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/delegations/{delegation_id}/revoke",
  input: z.object({ project_id: rowId, delegation_id: rowId }),
  output: DelegationRow,
  permissions: ["project.read"],
  // Ending someone's authority is always open, the project archived or not.
  archived: "allowed",
  confirmation: "Revoke this delegation.",
  destructive: true,
  description:
    "Ends a delegation now, by its delegator or whoever manages the project's assignments. Decisions made under it stand.",
});

export const assignmentContracts = [
  listAssignments,
  getAssignment,
  snoozeAssignment,
  unsnoozeAssignment,
  listDelegations,
  delegate,
  revokeDelegation,
];
