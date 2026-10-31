import { z } from "zod";
import { since } from "../api-versions.ts";
import { RequirementEvaluation } from "../evaluation.ts";
import {
  emailAddress,
  idOf,
  instantOf,
  isTimeZone,
  optionalInstant,
  queryBoolean,
  recordedReason,
  rowId,
} from "../inputs.ts";
import {
  assignmentDueGroups,
  assignmentSorts,
  assignmentWhose,
  delegableKinds,
  delegationStandings,
  sortDirections,
} from "../lists.ts";
import { countedPage, limitUpTo, page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";
import { ReturnedAsks } from "../return-asks.ts";
import { AccessCodeState, AssignmentRow, CaseRow, EvidenceItem, Fact } from "./cases.ts";

/**
 * An Assignment as a list of them shows it, so a person can choose what to open first: what the
 * Requirement asks of them ("Decide on Approval."), from the engine; the case's two lead facts as
 * the case page shows them; when the assignment opened; its deadline as its own sentence and day while
 * the Requirement is still to be worked; whether it is due soon; how many comments on the case the
 * caller has not read, so one row carries both what waits and what was said; whether the caller
 * may take it from its pool with `claim-assignment`; and who took it from its pool (2).
 */
export const AssignmentListItem = AssignmentRow.extend({
  /** The case's process, which the list filters by. */
  process_id: z.string(),
  process_name: z.string(),
  ask: z.string().nullable(),
  facts: z.array(Fact.omit({ slug: true })),
  since: z.string(),
  due_sentence: z.string().nullable(),
  /**
   * The day the deadline names, `YYYY-MM-DD`, when it is a day (counted in business days or from a
   * fact): `due_at` is then the midnight that ends that day in the calendar's zone, the next day's
   * date in UTC. Null for a deadline that is an instant, and when `due_sentence` is.
   */
  due_on: z.string().nullable(),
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
  input: z.strictObject({
    mine: queryBoolean,
    case_id: rowId.optional(),
    /** The deadline group: past its deadline, due within 48 hours, or neither. */
    due: z.enum(assignmentDueGroups).optional(),
    /** The requirement by its name as the row says it (`requirement_name`). */
    requirement_name: z.string().min(1).max(200).optional(),
    /** Whose: one naming a person, the caller or a delegator (`named`), or one waiting on a role's pool no one took (`shared`). */
    whose: since(z.enum(assignmentWhose).optional(), "2026-10-21"),
    project_id: rowId.optional(),
    process_id: rowId.optional(),
    sort: z.enum(assignmentSorts).default("created"),
    direction: z.enum(sortDirections).default("asc"),
    ...pageInput,
    // Each case on a page is read whole to say what it asks, so a page is at most 25.
    limit: limitUpTo(25),
  }),
  output: countedPage(AssignmentListItem).extend({
    /**
     * On the first page, the requirement names of the assignments every filter but the
     * requirement's own keeps, by code unit, which a requirement filter chooses from; null on a page
     * read by cursor.
     */
    requirement_names: z.array(z.string()).nullable(),
  }),
  permissions: [],
  description:
    "Assignments: mine, by case, by deadline group (overdue, due soon, or later), requirement name, whose (naming a person, or shared in a pool no one took), project, and process, ordered by creation, by deadline, or by when each opened, either way, 25 at most to a page, the first page saying how many match and which requirement names the other filters keep. Each says what its requirement asks of the caller, the case's lead facts, when it opened, when it is due and whether that is within 48 hours, and how many comments on the case the caller has not read, whether the caller may take it from its pool, and who took it. Mine includes the open assignments waiting on a role the caller holds in the case's project, unless the caller may not act on them, as when they already decided or a rule keeps them from deciding, and those waiting on a member whose delegation to the caller is in force, each saying whose it is.",
});

/**
 * A requirement the caller returned that still waits for what it sent back (owner decision
 * 2026-10-21): its deadline is paused, and My work lists it under "Waiting on the requester", or
 * "Waiting on others" when what it returned is not a submission.
 */
export const ReturnedItem = z
  .object({
    case_id: z.string(),
    project_id: z.string(),
    case_number: z.int(),
    case_title: z.string(),
    process_name: z.string(),
    requirement_id: z.string(),
    requirement_name: z.string(),
    /** When it was returned, from when its deadline is paused. */
    returned_at: z.string(),
    /** The engine's sentence: "Waiting for Quote to be resubmitted." */
    waiting: z.string(),
    /** Whom it waits on: the requester, for a submission returned, else others. */
    waiting_on: z.enum(["requester", "others"]),
    /** "Its deadline is paused until Quote is resubmitted."; null without a deadline. */
    due_sentence: z.string().nullable(),
  })
  .meta({ id: "ReturnedItem" });
export type ReturnedItem = z.infer<typeof ReturnedItem>;

export const listReturned = contract({
  name: "list-returned",
  group: "assignments",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/returned",
  input: z.strictObject({}),
  output: z.object({ items: z.array(ReturnedItem) }),
  permissions: [],
  description:
    "The requirements the caller returned, in every project they can read, that still wait for what they sent back, oldest return first, at most 100: each with its case, what it waits for, and its deadline, which is paused until it comes back.",
});

/**
 * What My work marks on each of the caller's assignment rows (wave 7, IW-3, OWN-1), a read of its
 * own beside the rows: it changes with the case and with what reaches the caller, not with the
 * assignment the change feed sends, so a client reads it again on every change to a case.
 */
export const WorkSignals = z
  .object({
    /**
     * What the case's Checks found, from their stored results and pending jobs alone: of the newest
     * shown result of each Check on the case's current files and on this requirement, how many
     * found a concern, were not sure or could not run, or found nothing; how many are still
     * running; and whether any is set up. A result the sample hides is left out, and a deadline is
     * never counted.
     */
    checks: z.object({
      concerns: z.int(),
      unsettled: z.int(),
      clear: z.int(),
      running: z.int(),
      set_up: z.boolean(),
    }),
    /**
     * When it last changed for the caller: when it opened, or the newest notice about its case
     * that reached them, whichever is later; My work marks it new or changed after its last look.
     */
    changed_at: z.string(),
  })
  .meta({ id: "WorkSignals" });
export type WorkSignals = z.infer<typeof WorkSignals>;

export const listWorkSignals = contract({
  name: "list-work-signals",
  group: "assignments",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/work-signals",
  input: z.strictObject({ assignment_ids: z.array(rowId).max(200) }),
  output: z.object({
    /** By the assignment's id; an assignment the caller cannot read is not named. */
    signals: z.record(z.string(), WorkSignals),
  }),
  permissions: [],
  description:
    "For each of the assignments given, what its case's checks found (concerns, not sure or could not run, nothing, still running, and whether any is set up) and when it last changed for the caller, which My work groups and marks its rows by.",
});

export const getAssignment = contract({
  name: "get-assignment",
  group: "assignments",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/assignments/{assignment_id}",
  input: z.strictObject({ assignment_id: rowId }),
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
    /**
     * The delegations made together across projects (wave 7, SA-6), which revoke together; null
     * for one made alone.
     */
    group_id: since(z.string().nullable(), "2026-10-21"),
    /** The time zone its days are named in, whose local midnights it starts and ends at; null for UTC. */
    time_zone: since(z.string().nullable(), "2026-10-21"),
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
  input: z.strictObject({ project_id: rowId.optional(), ...pageInput }),
  output: page(DelegationRow),
  permissions: [],
  description:
    "Delegations: those the caller made or holds, and every one of a project where the caller manages assignments, in one project when named, in the order they were made.",
});

/** What a delegation names besides its project: from whom, to whom, which kinds, and when. */
const delegationFields = {
  /** The delegator: the caller when absent; another member only for whoever manages assignments. */
  from_actor_id: rowId.optional(),
  to_actor_id: idOf("Choose a member."),
  requirement_kinds: z
    .array(z.enum(delegableKinds, { error: "Choose review, approval, or submission." }), {
      error: "Choose at least one kind of requirement.",
    })
    .min(1, "Choose at least one kind of requirement.")
    .max(delegableKinds.length, "Choose each kind of requirement once."),
  /** When it starts; now when absent or earlier. */
  starts_at: optionalInstant,
  /** When it stops holding: the next midnight UTC after the last day it holds, within five years. */
  ends_at: instantOf("Choose when it ends.").transform((d) => new Date(d)),
  /** Why, kept in the audit entry: "Annual leave" (wave 7, SA-6). */
  reason: since(recordedReason, "2026-10-21"),
  /**
   * The IANA time zone the person named its days in, whose local midnights `starts_at` and
   * `ends_at` are; its sentences say its days there. Absent, the delegator's own zone, else UTC.
   */
  time_zone: since(
    z
      .string({ error: "Choose a time zone such as America/New_York." })
      .refine(isTimeZone, "Choose a time zone such as America/New_York.")
      .optional(),
    "2026-10-21",
  ),
};

export const delegate = contract({
  name: "delegate",
  group: "assignments",
  kind: "write",
  dryRun: true,
  tier: 2,
  sensitive: ["access"],
  method: "POST",
  path: "/projects/{project_id}/delegations",
  input: z.strictObject({
    project_id: rowId,
    ...delegationFields,
  }),
  output: DelegationRow,
  status: 201,
  permissions: ["project.assignments.complete"],
  confirmation: "Delegate these decisions.",
  errors: ["delegate-not-permitted", "project-archived"],
  description:
    "Lets another member decide requirements of the kinds named for the delegator, in one project, from `starts_at` until `ends_at`. The delegate must read every case of the project and complete assignments there. It creates no assignment: the delegate's own list shows the delegator's open assignments, and the delegator is still asked.",
});

/**
 * One delegation in each project named, made together and revoked together (wave 7, SA-6), as
 * ServiceNow's delegate covers every assignment of a person: for a leave across projects.
 */
export const delegateAcrossProjects = contract({
  name: "delegate-across-projects",
  group: "assignments",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  sensitive: ["access"],
  method: "POST",
  path: "/delegations",
  input: z.strictObject({
    project_ids: z
      .array(rowId, { error: "Choose at least one project." })
      .min(1, "Choose at least one project.")
      .max(50, "Choose 50 or fewer projects.")
      .refine((ids) => new Set(ids).size === ids.length, "Name each project once."),
    ...delegationFields,
  }),
  output: z.object({ items: z.array(DelegationRow) }).meta({ id: "DelegationGroup" }),
  status: 201,
  permissions: ["project.assignments.complete"],
  confirmation: "Delegate these decisions in every project named.",
  errors: ["delegate-not-permitted", "project-archived"],
  description:
    "Makes one delegation in each project named, as `delegate` makes one, all or none: a project where the delegation could not be made refuses them all, naming it. They share a `group_id` and revoking one revokes them all. The caller decides in each project for their own, or manages assignments in each for another's (`from_actor_id`).",
});

export const revokeDelegation = contract({
  name: "revoke-delegation",
  group: "assignments",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  method: "POST",
  path: "/projects/{project_id}/delegations/{delegation_id}/revoke",
  input: z.strictObject({
    project_id: rowId,
    delegation_id: rowId,
    /** Why, kept in the audit entry (wave 7, SA-6). */
    reason: since(recordedReason, "2026-10-21"),
  }),
  output: DelegationRow,
  permissions: ["project.read"],
  // Ending someone's authority is always open, the project archived or not.
  archived: "allowed",
  confirmation: "Revoke this delegation.",
  destructive: true,
  description:
    "Ends a delegation now, by its delegator or whoever manages the project's assignments, with every delegation made together with it that the caller may end. Decisions made under it stand.",
});

/**
 * Sends an Assignment's notice again after its delivery failed, with a new link, as DocuSign's
 * correct-and-resend does (wave 5; docs/api-surface.md, Notices): to the person's address, or, for
 * an External Participant, to the corrected address given, which replaces theirs.
 */
export const sendNoticeAgain = contract({
  name: "send-notice-again",
  group: "assignments",
  kind: "write",
  tier: 2,
  sensitive: ["outside"],
  method: "POST",
  path: "/projects/{project_id}/cases/{case_id}/delivery-failures/{delivery_failure_id}/send-again",
  input: z.strictObject({
    project_id: rowId,
    case_id: rowId,
    delivery_failure_id: rowId,
    /** An External Participant's corrected address; a Member's comes from their invitation. */
    email: emailAddress.optional(),
  }),
  output: z
    .object({
      notification_id: z.string(),
      /** The address it goes to, lower-case. */
      address: z.string(),
      /** Whether the request corrected the person's address. */
      address_changed: z.boolean(),
    })
    .meta({ id: "SentAgain" }),
  permissions: ["project.assignments.manage"],
  // An archived project's cases are read only: no notice goes out from one.
  errors: ["project-archived"],
  confirmation: "Send the notice again, with a new link.",
  description:
    "Sends the notice of an assignment whose delivery failed again, with a new link, to the person's address, or to a corrected address for a person invited for a party, which replaces theirs. Clears the address's delivery failure. Refused for a person who marked the notice as spam, and for an assignment no longer open.",
});

/** A code as a person types it: letters and digits, spaces and dashes left out, any case. */
export const accessCodeInput = z
  .string()
  .max(200, "Use 6 to 32 letters and digits.")
  .transform((code) => code.replace(/[\s-]/g, "").toUpperCase())
  .pipe(
    z
      .string()
      .regex(/^[A-Z0-9]{6,32}$/, "Use 6 to 32 letters and digits. Spaces and dashes are left out."),
  );

/**
 * Sets the access code a person invited for a party enters on the Requirements of this case that
 * ask for one, replacing any earlier code and lifting a lock, and sends any ask of theirs that
 * waited for it; OfRecord never sends the code, so the asker gives it to them another way. By the
 * person the case is for or whoever manages the project's assignments, each holding
 * `project.assignments.complete`; from OfRecord's own pages only, so no assistant or outside client
 * carries a code. A write outside the engine that changes an outside person's access, so it runs
 * under the case's lock, is server-confirmed, and is never undone, as a command is.
 */
export const setAccessCode = contract({
  name: "set-access-code",
  group: "assignments",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  ownPagesOnly: true,
  secret: ["code"],
  since: "2026-10-21",
  method: "POST",
  path: "/projects/{project_id}/cases/{case_id}/access-codes/{actor_id}",
  input: z.strictObject({
    project_id: rowId,
    case_id: rowId,
    actor_id: rowId,
    code: accessCodeInput,
  }),
  output: AccessCodeState,
  permissions: ["project.assignments.complete"],
  errors: ["project-archived"],
  confirmation: "Set the access code.",
  description:
    "Sets the access code a person invited for a party enters before their emailed page shows a requirement that asks for one, replacing any earlier code and lifting a lock after too many wrong tries, and sends any ask of theirs that waited for it. By the person the case is for or whoever manages the project's assignments, under the case's lock. The code is never sent or answered.",
});

export const assignmentContracts = [
  listAssignments,
  getAssignment,
  listReturned,
  listWorkSignals,
  listDelegations,
  delegate,
  delegateAcrossProjects,
  revokeDelegation,
  sendNoticeAgain,
  setAccessCode,
];
