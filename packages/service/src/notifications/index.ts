import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import type { notificationDropReasons, notificationKinds } from "@ofrecord/db/schema";
import {
  accessCode,
  askedBeforeEscalation,
  type CaseState,
  cantDo,
  commentNotice,
  dueShort,
  evaluate,
  formatDateTime,
  inboxReason,
  type ParticipantAsk,
  SOMEONE,
  stepSubject,
} from "@ofrecord/engine";
import {
  type Evaluation,
  type HeldNoticeKind,
  heldNoticeKinds,
  inboxNoticeKinds,
} from "@ofrecord/schemas";
import { commentPlainText, mentionIds } from "@ofrecord/schemas/comment-markdown";
import { UNDO_HOLD_MS } from "@ofrecord/schemas/undo";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { issueMagicLink, linkBySecret } from "../auth/magic-links.ts";
import {
  codeLockedId,
  currentCode,
  participantName,
  queueAskForCode,
  requiresAccessCode,
} from "../cases/access-codes.ts";
import { loadRequirementSpec, RequirementCatalog } from "../cases/catalog.ts";
import { caseReaders } from "../cases/eligibility.ts";
import { evidenceItems } from "../cases/evidence-items.ts";
import { type LoadedCase, loadCase } from "../cases/load-state.ts";
import { causeActorIds, causeSentence, type StoredCause } from "../cases/no-one.ts";
import { dueOf } from "../cases/plain-due.ts";
import { caseFacts, keyFactsOf, participantHeading, readCaseHeading } from "../cases/summary.ts";
import { queueCardPost } from "../chat/queue.ts";
import { returnedTo } from "../checks/asks-standing.ts";
import { caseChecks } from "../checks/case-checks.ts";
import { concernsFrom } from "../checks/concerns.ts";
import { commentNow } from "../comments/reads.ts";
import { CANT_PREFIX, cantTarget } from "../email/cant-id.ts";
import { eventFollowers } from "../event-followers.ts";
import type { OutboundEvent } from "../events.ts";
import { addressedKinds, groupKeyOfNotice, heldForUndo } from "../inbox/groups.ts";
import { holdCases } from "../inbox/state.ts";
import { defineJobKind } from "../jobs/define.ts";
import {
  activeMembers,
  actorNames,
  inviterOf,
  participantParties,
  type Recipient,
  recipientsIn,
} from "../members.ts";
import { asActor, asSystem, holds, systemActorOf } from "../permissions.ts";
import { writeEvents } from "../registry/context.ts";
import type { OperationContext } from "../registry/definition.ts";
import { type Scope, scopeOf } from "../scope.ts";
import { one, rows, type Tx, withSession } from "../session/index.ts";
import { jsonb, lockTx, textArray, uuidArray } from "../sql.ts";
import { headerText } from "../text.ts";
import { deadlineRecipientsOf } from "./addressees.ts";
import { addressSuppresses } from "./addresses.ts";
import { deliveryNext } from "./delivery-notes.ts";
import { DELIVERY_REQUIREMENT_PREFIX, noticeReference } from "./delivery-queue.ts";
import { type Outgoing, recordSend, stage, staged } from "./outbox.ts";
import { modesOf } from "./preferences.ts";
import {
  type Addressed,
  type AssignmentNotice,
  type CeilingNotice,
  type CommentNotice,
  type DecisionNotice,
  type DelegationNotice,
  type DigestNotice,
  type ExportNotice,
  type ImportNotice,
  type InvitationNotice,
  type MeetingInvitationNotice,
  type NoticeCase,
  type NoticeContent,
  type ParticipantNotice,
  type ParticipantResultNotice,
  renderNotice,
  type UnattendedNotice,
  type ViewMatchedNotice,
} from "./templates.ts";
import { unsubscribeHeaders } from "./unsubscribe.ts";

/**
 * Notifications (DECISIONS.md, notifications are records): a row per notice, written in the
 * transaction that caused it and sent by a job through the email port. The key makes one notice
 * per recipient per kind per Assignment, except that a repair may replace one dropped because the
 * recipient had lost their grant or was not an active Member; the job re-reads the Assignment and the recipient's
 * eligibility at send time and drops a notice that no longer applies. A notice is sent at most once
 * per successful attempt and tried up to five times; one that never sends stays unsent, with its
 * `job_failed` audit.
 */
export const SEND_NOTIFICATION_JOB = "send-notification";

/** The id prefix of an acknowledgement raised because a job failed (raise.ts). */
export const RAISED_REQUIREMENT_PREFIX = "failed-job-";

export type NoticeKind = (typeof notificationKinds)[number];
export type DropReason = (typeof notificationDropReasons)[number];

/** Drops that say nothing about the work, only the person: a repair may tell them again. */
export const replaceableDrops: readonly DropReason[] = ["not_eligible", "no_email"];

export const noticeKey = {
  of: (kind: NoticeKind, rowId: string, actorId: string) => `${kind}:${rowId}:${actorId}`,
  /**
   * A repair's notice: `n` is how many notices of that Assignment the person already has, so a
   * notice that replaces one dropped for a lost grant or a missing Member can be written again.
   */
  repaired: (kind: NoticeKind, assignmentId: string, actorId: string, n: number) =>
    `${kind}:${assignmentId}:${actorId}:${n}`,
  /**
   * A scheduled reminder or due-soon warning, by its number among the Assignment's, so each is told
   * once. It has `repaired`'s shape but never meets it: a repair's notices are never reminders
   * (cases/projections.ts), so the two stay apart.
   */
  reminder: (kind: "reminder" | "due_soon", assignmentId: string, actorId: string, n: number) =>
    `${kind}:${assignmentId}:${actorId}:${n}`,
  /** That no one can act on a Requirement, by its row and when that began, to each manager told. */
  unattended: (requirementRowId: string, since: Date, actorId: string) =>
    `no_one_able:${requirementRowId}:${since.toISOString()}:${actorId}`,
  resent: (linkId: string) => `resent:${linkId}`,
  /**
   * A failed notice sent again (send-again.ts), by its failure and how many sent again already went,
   * so a request while one still waits keys that one.
   */
  sentAgain: (failureId: string, gone: number) => `sent-again:${failureId}:${gone}`,
  jobFailed: (jobId: string, actorId: string) => `job_failed:${jobId}:${actorId}`,
  /** By the invitation's audit entry, or by the Member the operator's new organization invited. */
  invited: (id: string) => `invited:${id}`,
  /** By the raise's audit entry and the administrator told (A). */
  ceilingRaised: (auditId: string, actorId: string) =>
    `checks_ceiling_raised:${auditId}:${actorId}`,
  /** One summary per recipient per day of their own, by the date where they are. */
  digest: (actorId: string, day: string) => `digest:${actorId}:${day}`,
  /** A reminder a Member set on a Case, by the instant it was set for (inbox/remind-me.ts). */
  selfReminder: (caseId: string, actorId: string, at: string) =>
    `self_reminder:${caseId}:${actorId}:${at}`,
  /** A watched Process archived, to each manager told, by the instant it was archived. */
  processArchived: (processId: string, at: Date, actorId: string) =>
    `process-archived:${processId}:${at.toISOString()}:${actorId}`,
  /** An export that failed, or is ready, told once to whoever asked for it. */
  exportFailed: (exportId: string) => `export_failed:${exportId}`,
  exportReady: (exportId: string) => `export_ready:${exportId}`,
  /** An outside participant's receipt, by their Decision, and its acceptance, by what they sent. */
  received: (decisionId: string) => `received:${decisionId}`,
  accepted: (sentId: string) => `accepted:${sentId}`,
  /** A notice held for its access code and sent again once the code is set, by the held notice. */
  accessCodeReleased: (noticeId: string) => `access-code-released:${noticeId}`,
  /** A Case newly matching a subscribed View, by the View, the Case, and when it matched. */
  viewMatched: (viewId: string, caseId: string, at: Date, actorId: string) =>
    `view_matched:${viewId}:${caseId}:${at.toISOString()}:${actorId}`,
  /** An import applied in the background, by its job and the attempt that finished it. */
  importDone: (jobId: string, attempt: string) => `import_done:${jobId}:${attempt}`,
  /** An audit watch's finding, by the watch's job kind, its Project and finding, to each manager. */
  auditWatch: (jobKind: string, projectId: string, findingKey: string, actorId: string) =>
    `${jobKind}:${projectId}:${findingKey}:${actorId}`,
  /**
   * A delegation told to its delegate, by its group and delegate; an end also by its instant, so a
   * second partial end of one group is told too.
   */
  delegation: (kind: "delegated" | "delegation_ended", groupKey: string, endedAt?: Date) =>
    endedAt ? `${kind}:${groupKey}:${endedAt.toISOString()}` : `${kind}:${groupKey}`,
};

export interface NoticeInput {
  kind: NoticeKind;
  key: string;
  /** The recipient. */
  actorId: string;
  projectId: string | null;
  caseId: string | null;
  assignmentId: string | null;
  sendAfter?: Date;
  detail?: Record<string, unknown>;
  /** Told in the Inbox alone: recorded dropped (`inbox_only`), so no email is sent (wave 7, IW-7). */
  inboxOnly?: boolean;
}

/**
 * Records notices and enqueues their sends, two statements however many; a notice whose key already
 * exists is left as it is. A kind the recipient hears of in the daily summary is held, with no
 * send, and one they turned off is recorded dropped (`preference`), by `modesOf`. Answers the ids
 * of the notices recorded.
 */
export async function createNotices(
  tx: Tx,
  scope: Scope,
  inputs: readonly NoticeInput[],
): Promise<string[]> {
  if (inputs.length === 0) return [];
  const modeOf = await modesOf(tx, scope, inputs);
  const datedAt = await addressedDates(tx, scope, inputs);
  const each = inputs.map((n) => {
    const mode = modeOf(n.actorId, n.kind);
    return {
      ...n,
      id: uuidv7(),
      createdAt: datedAt(n),
      sendAfter: n.sendAfter ?? scope.now,
      held: !n.inboxOnly && mode === "daily",
      droppedAt: n.inboxOnly || mode === "off" ? scope.now : null,
      dropReason: n.inboxOnly ? "inbox_only" : mode === "off" ? "preference" : null,
    };
  });
  // As the System Actor: a notice is its recipient's alone (ADR 0012), so its writer cannot read it
  // back, and the inbox event that announces it is written as the System Actor too.
  const inserted = await asSystem(tx, scope, (inner) =>
    rows<{
      id: string;
      send_after: Date;
      held: boolean;
      dropped: boolean;
      kind: NoticeKind;
      actor_id: string;
      project_id: string | null;
      case_id: string | null;
      detail: Record<string, unknown> | null;
    }>(
      inner,
      sql`INSERT INTO notifications (id, organization_id, project_id, case_id, assignment_id, actor_id, kind, key, send_after, held, dropped_at, drop_reason, detail, created_at, created_by_actor_id)
        SELECT n.id, ${scope.organizationId}::uuid, n."projectId", n."caseId", n."assignmentId", n."actorId", n.kind, n.key, n."sendAfter", n.held, n."droppedAt", n."dropReason", coalesce(n.detail, '{}'), n."createdAt", ${scope.actorId}::uuid
          FROM jsonb_to_recordset(${jsonb(each)}) AS n(id uuid, "projectId" uuid, "caseId" uuid, "assignmentId" uuid, "actorId" uuid, kind text, key text, "sendAfter" timestamptz, held boolean, "droppedAt" timestamptz, "dropReason" text, detail jsonb, "createdAt" timestamptz)
        ON CONFLICT (organization_id, key) DO NOTHING
        RETURNING id, send_after, held, dropped_at IS NOT NULL AS dropped, kind, actor_id, project_id, case_id, detail`,
    ),
  );
  const sent = inserted.filter((n) => !n.held && !n.dropped);
  const sendAfter = new Map(sent.map((n) => [n.id, n.send_after]));
  await sendNotification.enqueueAll(
    tx,
    scope,
    sent.map((n) => ({ notification_id: n.id })),
    { runAt: (p) => sendAfter.get(p.notification_id) },
  );
  // Last: outside an operation it writes its events now, under the Organization's events lock,
  // which is held until commit and so must be the transaction's last statement (writeEvents).
  // A news held for an Undo window is announced by its send, once the window has passed and it
  // still stands, never as it is written (review R2-S1).
  await announce(
    tx,
    scope,
    inserted.filter((n) => !held(n.kind) || n.send_after <= scope.now),
  );
  return inserted.map((n) => n.id);
}

/**
 * When each notice is dated: now, but a mention, reply, or Return on a case, which a decision does
 * not answer, after the recipient's marks on the case's group as they stand once the case is held,
 * so one whose transaction began before a decision marked the group Done, and commits after it,
 * reopens the group instead of hiding under the mark (review R2-S3). It holds the cases, not the
 * recipients' groups, in the one order every inbox write keeps (`holdCases`, review R2 lock order).
 */
async function addressedDates(
  tx: Tx,
  scope: Scope,
  inputs: readonly NoticeInput[],
): Promise<(n: NoticeInput) => Date> {
  const addressed = inputs.filter(
    (n): n is NoticeInput & { caseId: string } =>
      n.caseId !== null && (addressedKinds as readonly string[]).includes(n.kind),
  );
  if (addressed.length === 0) return () => scope.now;
  await holdCases(
    tx,
    scope,
    addressed.map((n) => n.caseId),
  );
  const pairs = [...new Set(addressed.map((n) => `${n.actorId} case:${n.caseId}`))];
  const marks = await asSystem(tx, scope, (inner) =>
    rows<{ pair: string; mark: Date | null }>(
      inner,
      sql`SELECT actor_id::text || ' ' || group_key AS pair, GREATEST(read_through, done_through) AS mark
            FROM inbox_states WHERE actor_id::text || ' ' || group_key = ANY(${textArray(pairs)})`,
    ),
  );
  const after = new Map(marks.flatMap((m) => (m.mark ? [[m.pair, m.mark] as const] : [])));
  return (n) => {
    const mark = n.caseId ? after.get(`${n.actorId} case:${n.caseId}`) : undefined;
    return mark && mark >= scope.now ? new Date(mark.getTime() + 1) : scope.now;
  };
}

const listed: readonly string[] = inboxNoticeKinds;
const held = (kind: string) => (heldForUndo as readonly string[]).includes(kind);

/**
 * The event that tells a recipient's open inbox of each notice it lists (ADR 0012): written as the
 * System Actor and read by the recipient its payload names alone, queued for the operation's
 * transaction when there is one, else written now.
 */
async function announce(
  tx: Tx,
  scope: Scope,
  notices: {
    id: string;
    kind: string;
    actor_id: string;
    project_id: string | null;
    case_id: string | null;
    detail: Record<string, unknown> | null;
  }[],
): Promise<void> {
  const events: OutboundEvent[] = notices
    .filter((n) => listed.includes(n.kind))
    .map((n) => ({
      type: "notification.created",
      subjectId: n.id,
      projectId: n.project_id,
      ...(n.case_id ? { caseId: n.case_id } : {}),
      payload: {
        actor_id: n.actor_id,
        notification_id: n.id,
        kind: n.kind,
        group_key: groupKeyOfNotice(n),
      },
      system: true,
    }));
  if (events.length === 0) return;
  if (scope.emit) scope.emit(events);
  else await writeEvents(tx, scope, events, eventFollowers);
}

/** Records a notice and enqueues its send; null when a notice with the key already exists. */
export const createNotice = async (
  tx: Tx,
  scope: Scope,
  input: NoticeInput,
): Promise<string | null> => (await createNotices(tx, scope, [input]))[0] ?? null;

/** An Assignment row a command opened, and how. */
export interface OpenedAssignment {
  id: string;
  requirementId: string;
  assigneeActorId: string | null;
  via: "created" | "reassigned" | "escalated" | "fallback";
}

/** The Return a command recorded, when it named the Requirements now open again. */
export interface Returning {
  byActorId: string;
  rationale?: string;
  fromRequirementId: string;
  requirementIds: string[];
}

/** Who an Assignment asks: its assignee, or for a pool Assignment everyone the Requirement waits on. */
const recipientsOf = (
  assigneeActorId: string | null,
  requirement: Evaluation["requirements"][number] | undefined,
): string[] => (assigneeActorId ? [assigneeActorId] : (requirement?.waitingOn ?? []));

/** What a notice of an opened Assignment keeps: who returned it, or how it came to the recipient. */
function openedDetail(
  kind: NoticeKind,
  via: OpenedAssignment["via"],
  returning: Returning | undefined,
): Record<string, unknown> | undefined {
  if (kind === "returned" && returning)
    return {
      by_actor_id: returning.byActorId,
      rationale: returning.rationale ?? null,
      from_requirement_id: returning.fromRequirementId,
    };
  if (via === "escalated") return { escalated: true };
  return via === "fallback" ? { fallback: true } : undefined;
}

/**
 * One notice per recipient for each Assignment a command opened: `reassigned` when a reassignment
 * opened it, to those its Requirement did not already wait on, `returned` when a Return reopened
 * its Requirement, else `assigned`, which says so when an escalation opened it. An escalation's
 * Assignment tells the people the escalation added, and the policy's those its policy asks
 * (docs/api-surface.md, Notices). The Actor whose own command opened it is not told about it.
 */
export async function noticeOpenedAssignments(
  tx: Tx,
  scope: Scope,
  input: {
    projectId: string;
    caseId: string;
    opened: OpenedAssignment[];
    /** The state the evaluation after came from, whose eligibility says whom the policy asks. */
    state: CaseState;
    /** The evaluation before the command, whose waiting on a reassignment does not tell again. */
    before?: Evaluation;
    after: Evaluation;
    returning?: Returning | undefined;
    skipActorId?: string | undefined;
    /** One who stepped aside: the others are told, though it asked them already (wave 7, O25). */
    asideBy?: string | undefined;
    /** Leaves out a recipient of one Assignment, for a repair that tells only people not yet told. */
    skipRecipient?: (assignmentId: string, actorId: string) => boolean;
    /** The notice key; `noticeKey.of` when absent. */
    keyOf?: (kind: NoticeKind, assignmentId: string, actorId: string) => string;
    /** When a Requirement's notices may go, where not at once: held while a Check may decide it (A). */
    sendAfterOf?: (requirementId: string) => Date | undefined;
  },
): Promise<number> {
  const beforeEscalation = askedBeforeEscalation(input.state, scope.now);
  const notices = input.opened.flatMap((o) => {
    const requirement = input.after.requirements.find((r) => r.id === o.requirementId);
    const returned = input.returning?.requirementIds.includes(o.requirementId) === true;
    // A reassignment back to the pool asks its people as the pool does.
    const reassigned = o.via === "reassigned" && o.assigneeActorId !== null;
    const kind: NoticeKind = reassigned ? "reassigned" : returned ? "returned" : "assigned";
    const asked = input.before?.requirements.find((r) => r.id === o.requirementId)?.waitingOn;
    const sendAfter = input.sendAfterOf?.(o.requirementId);
    const detail = input.asideBy
      ? { aside_by_actor_id: input.asideBy }
      : openedDetail(kind, o.via, input.returning);
    // Whom the Requirement asks before its escalation, as the engine reads it: the reassignment
    // in force, else the policy; the escalation's Assignment tells those it added.
    const own = beforeEscalation.get(o.requirementId) ?? [];
    // An escalation's or a fallback's Assignment tells those it added; the policy's those it asks.
    const added = o.via === "escalated" || o.via === "fallback";
    return recipientsOf(o.assigneeActorId, requirement)
      .filter(
        (actorId) =>
          added !== own.includes(actorId) &&
          actorId !== input.skipActorId &&
          !input.skipRecipient?.(o.id, actorId) &&
          !(o.via === "reassigned" && !input.asideBy && asked?.includes(actorId)),
      )
      .map((actorId) => ({
        kind,
        key: (input.keyOf ?? noticeKey.of)(kind, o.id, actorId),
        actorId,
        projectId: input.projectId,
        caseId: input.caseId,
        assignmentId: o.id,
        ...(detail ? { detail } : {}),
        ...(sendAfter ? { sendAfter } : {}),
      }));
  });
  return (await createNotices(tx, scope, notices)).length;
}

/**
 * The deadline job's reminder: one `overdue` notice to each person the Requirement's own policy asks,
 * on the first open Assignment that asks them (docs/api-surface.md, Notices); where it asks an
 * Agent, to the people its Draft would be addressed to (`deadlineRecipients`, ADR 0017, section 8).
 */
export async function noticeOverdue(
  ctx: OperationContext,
  input: {
    caseId: string;
    requirementId: string;
    assignments: { id: string; assignee_actor_id: string | null }[];
  },
): Promise<number> {
  if (input.assignments.length === 0) return 0;
  const loaded = await loadCase(ctx, { caseId: input.caseId });
  const requirement = evaluate(loaded.state, ctx.now).requirements.find(
    (r) => r.id === input.requirementId,
  );
  // Whom it asks before its escalation: the reassignment in force, else the policy.
  const own = new Set(askedBeforeEscalation(loaded.state, ctx.now).get(input.requirementId));
  const told = new Set<string>();
  const notices: NoticeInput[] = [];
  for (const a of input.assignments) {
    const asked = recipientsOf(a.assignee_actor_id, requirement).filter((id) => own.has(id));
    for (const actorId of await deadlineRecipientsOf(ctx, loaded, input.requirementId, asked)) {
      if (told.has(actorId)) continue;
      told.add(actorId);
      notices.push({
        kind: "overdue",
        key: noticeKey.of("overdue", a.id, actorId),
        actorId,
        projectId: loaded.projectId,
        caseId: input.caseId,
        assignmentId: a.id,
      });
    }
  }
  return (await createNotices(ctx.tx, scopeOf(ctx), notices)).length;
}

/**
 * The reminder job's notice (docs/process-definition.md, Reminders): a `reminder`, or for the
 * warning before the deadline a `due_soon`, to each person the Assignment asks (for an Agent, the
 * people its Draft would be addressed to, `deadlineRecipients`), sent at once
 * through the inbox and email as an overdue notice is; keyed by its number, so each is told once.
 */
export async function noticeReminder(
  ctx: OperationContext,
  input: {
    loaded: LoadedCase;
    requirement: Evaluation["requirements"][number];
    assignment: { id: string; assignee_actor_id: string | null };
    number: number;
    max: number;
    warning: boolean;
  },
): Promise<number> {
  const kind = input.warning ? ("due_soon" as const) : ("reminder" as const);
  const asked = recipientsOf(input.assignment.assignee_actor_id, input.requirement);
  const recipients = await deadlineRecipientsOf(ctx, input.loaded, input.requirement.id, asked);
  const notices = recipients.map((actorId) => ({
    kind,
    key: noticeKey.reminder(kind, input.assignment.id, actorId, input.number),
    actorId,
    projectId: input.loaded.projectId,
    caseId: input.loaded.row.id,
    assignmentId: input.assignment.id,
    detail: { number: input.number, max: input.max },
  }));
  return (await createNotices(ctx.tx, scopeOf(ctx), notices)).length;
}

/**
 * A person's reminder (wave 7, `remind`): one `reminder` notice to each person the Requirement
 * waits on, on the open Assignment that asks them, the first that does, keyed by the history entry
 * that records it, so each is told once however many Assignments ask them.
 */
export async function noticeManualReminder(
  ctx: OperationContext,
  input: {
    loaded: LoadedCase;
    /** Whom `remindTargets` gave, the same people the history entry names. */
    recipients: readonly { actorId: string; assignmentId: string }[];
    historyId: string;
  },
): Promise<void> {
  await createNotices(
    ctx.tx,
    scopeOf(ctx),
    input.recipients.map(({ actorId, assignmentId }) => ({
      kind: "reminder" as const,
      key: noticeKey.of("reminder", input.historyId, actorId),
      actorId,
      projectId: input.loaded.projectId,
      caseId: input.loaded.row.id,
      assignmentId,
      // Who reminded them, which the notice and the inbox name (wave 7).
      detail: { by_actor_id: ctx.actor.id },
    })),
  );
}

/**
 * The resend a used, expired, or revoked link's page offers: one `resent` notice per link, to the
 * link's own recipient, recorded as the System. The answer is the same whatever the link's state,
 * so the form tells a visitor nothing; the send job drops the notice if the Assignment has closed.
 */
export async function resendMagicLink(db: Db, secret: string, now: Date): Promise<void> {
  const link = await linkBySecret(db, secret);
  if (!link) return;
  const system = await withSession(db, { organizationId: link.organization_id }, (tx) =>
    systemActorOf(tx, link.organization_id),
  );
  if (!system) return;
  const session = { organizationId: link.organization_id, actorId: system.id };
  await withSession(db, session, async (tx) => {
    const assignment = await one<{ project_id: string; case_id: string }>(
      tx,
      sql`SELECT project_id, case_id FROM assignments WHERE id = ${link.assignment_id}`,
    );
    if (!assignment) return;
    await createNotice(
      tx,
      { organizationId: link.organization_id, actorId: system.id, now },
      {
        kind: "resent",
        key: noticeKey.resent(link.id),
        actorId: link.actor_id,
        projectId: assignment.project_id,
        caseId: assignment.case_id,
        assignmentId: link.assignment_id,
        detail: { link_id: link.id },
      },
    );
  });
}

export interface NoticeRow {
  id: string;
  project_id: string | null;
  case_id: string | null;
  assignment_id: string | null;
  actor_id: string;
  kind: NoticeKind;
  sent_at: Date | null;
  dropped_at: Date | null;
  detail: Record<string, unknown>;
}

/** A `NoticeRow`'s columns, as every read of a notice to send selects them. */
export const noticeColumns = sql`id, project_id, case_id, assignment_id, actor_id, kind, sent_at, dropped_at, detail`;

/** Drops the notices with one reason, once; a notice already sent or dropped is left alone by its caller's lock. */
export async function dropNotices(
  ctx: OperationContext,
  ids: readonly string[],
  reason: DropReason,
) {
  if (ids.length)
    await ctx.tx.execute(
      sql`UPDATE notifications SET dropped_at = ${ctx.now}, drop_reason = ${reason}, sealed_message = NULL WHERE id = ANY(${uuidArray([...ids])})`,
    );
}

const hostOf = (publicUrl: string) => new URL(publicUrl).host;

/**
 * The case as the notice names it, its facts read as `recipient`, so it names only what they may
 * read, and only the key few its Process names, as Brex's approval email shows the amount and
 * vendor alone: the rest are a press away (wave 7).
 */
async function noticeCase(tx: Tx, loaded: LoadedCase, recipient: string): Promise<NoticeCase> {
  const facts = await asActor(tx, recipient, (inner) => caseFacts(inner, loaded));
  const { key } = keyFactsOf(facts, loaded.definition.keyFacts);
  return { ...(await readCaseHeading(tx, loaded.row.id)), facts: key };
}

/**
 * A delivery failure's acknowledgement opens with the engine's sentence its addition recorded, then
 * what the recipient can do, worded by whether they hold `project.assignments.manage`.
 */
async function undeliveredLead(
  ctx: OperationContext,
  input: {
    requirement: Evaluation["requirements"][number];
    requirements: Evaluation["requirements"];
    recipient: string;
    projectId: string;
  },
): Promise<string | undefined> {
  const { requirement, requirements } = input;
  const recorded = requirement.changedBy?.reason;
  if (!requirement.id.startsWith(DELIVERY_REQUIREMENT_PREFIX) || !recorded) return undefined;
  const next = await deliveryNext(ctx.tx, {
    raisedRequirementId: requirement.id,
    requirementName: (id) => requirements.find((r) => r.id === id)?.name ?? id,
    mayReassign: await holds(
      ctx.tx,
      input.recipient,
      "project.assignments.manage",
      input.projectId,
    ),
  });
  return next ? `${recorded} ${next}` : recorded;
}

/**
 * The Checks that found a concern the case shows (`concernsFrom`), each by its name and how often
 * reviewers agreed with it: what a notice asking someone to decide names, so no one approves from
 * it unaware (clarity critique, decider). None when no Check found one.
 */
async function concernsNamed(
  ctx: OperationContext,
  loaded: LoadedCase,
): Promise<{ concerns?: string[] }> {
  const checks = await caseChecks(ctx, loaded, null);
  const shown = await evidenceItems(
    ctx,
    { caseId: loaded.row.id, state: loaded.state, asOf: null },
    checks,
  );
  const concerns = concernsFrom(shown, checks.requirements);
  const named = [
    ...new Set(concerns.map((c) => (c.trackRecord ? `${c.name}. ${c.trackRecord}` : c.name))),
  ];
  return named.length ? { concerns: named } : {};
}

/** Why an Assignment notice no longer applies at send time, or null when it still does. */
async function assignmentDrop(
  ctx: OperationContext,
  notice: NoticeRow,
): Promise<
  | { drop: DropReason }
  | {
      projectId: string;
      caseRequirementId: string;
      /** The Requirement's id on the case, which a task's link opens (wave 7). */
      requirementId: string;
      loaded: LoadedCase;
      requirements: Evaluation["requirements"];
      requirement: AssignmentNotice["requirement"];
    }
> {
  const assignment = await one<{
    status: string;
    assignee_actor_id: string | null;
    case_requirement_id: string;
    requirement_id: string;
    project_id: string;
    case_id: string;
    final_state: string | null;
  }>(
    ctx.tx,
    sql`SELECT a.status, a.assignee_actor_id, a.case_requirement_id, cr.requirement_id, a.project_id, a.case_id, c.final_state
          FROM assignments a
          JOIN case_requirements cr ON cr.id = a.case_requirement_id
          JOIN cases c ON c.id = a.case_id
         WHERE a.id = ${notice.assignment_id}`,
  );
  if (!assignment) return { drop: "closed" };
  if (assignment.final_state) return { drop: "case_ended" };
  if (assignment.status !== "open") return { drop: "closed" };
  const loaded = await loadCase(ctx, { caseId: assignment.case_id });
  // Read as its recipient, so the engine's sentences say "you" of them: "You set a condition".
  const requirements = evaluate(loaded.state, ctx.now, undefined, notice.actor_id).requirements;
  const requirement = requirements.find((r) => r.id === assignment.requirement_id);
  const asked = recipientsOf(assignment.assignee_actor_id, requirement).includes(notice.actor_id);
  const mayComplete = await holds(
    ctx.tx,
    notice.actor_id,
    "project.assignments.complete",
    assignment.project_id,
  );
  if (!requirement || !asked || !mayComplete) return { drop: "not_eligible" };
  const undelivered = await undeliveredLead(ctx, {
    requirement,
    requirements,
    recipient: notice.actor_id,
    projectId: assignment.project_id,
  });
  return {
    projectId: assignment.project_id,
    caseRequirementId: assignment.case_requirement_id,
    requirementId: assignment.requirement_id,
    loaded,
    requirements,
    requirement: {
      // A condition's part by the step it was set on, its words in the condition line after.
      name: stepSubject(
        requirement.id,
        requirement.name,
        (id) => requirements.find((r) => r.id === id)?.name,
      ),
      kind: requirement.kind,
      outcomes: requirement.outcomes.length,
      ...(requirement.evidence.missing.length
        ? {
            missing: {
              types: requirement.evidence.accepts.filter((t) => t.missing).map((t) => t.name),
            },
          }
        : {}),
      // A raised acknowledgement's addition recorded the failure as its reason (raise.ts).
      ...(requirement.id.startsWith(RAISED_REQUIREMENT_PREFIX) && requirement.changedBy?.reason
        ? { raised: requirement.changedBy.reason }
        : {}),
      ...(undelivered ? { undelivered } : {}),
      ...(requirement.origin === "condition" ? { condition: requirement.whyRequired } : {}),
      ...(requirement.noOneInvited ? { uninvited: requirement.noOneInvited.sentence } : {}),
      // A notice that asks to decide names what the checks found, as the page it opens does.
      ...(requirement.kind === "submission" ? {} : await concernsNamed(ctx, loaded)),
      ...(requirement.completedBy
        ? {
            task: taskWords(
              requirement,
              await participantName(ctx.tx, requirement.completedBy.setAccessCode),
            ),
          }
        : {}),
      ...cantTask(requirement, requirements),
      // The deadline as a date and how far off, never its rule (wave 7, outside O4).
      ...dueOf(requirement, ctx.now, loaded.state.calendar?.timeZone, false),
      overdue: requirement.overdue,
    },
  };
}

/**
 * The acknowledgement "Can't do this?" raises, as a task whose button opens the reassignment of the
 * Requirement the person cannot act on, through sign-in (wave 7, outside O25): its name, its one
 * sentence, and "Reassign Approval".
 */
function cantTask(
  requirement: Evaluation["requirements"][number],
  requirements: Evaluation["requirements"],
): Pick<AssignmentNotice["requirement"], "task"> {
  const target = cantTarget(requirement.id);
  if (!target) return {};
  const name = requirements.find((r) => r.id === target)?.name ?? target;
  return {
    task: {
      name: requirement.name,
      lead: requirement.changedBy?.reason ?? requirement.name,
      action: cantDo.action(name),
      opens: { requirementId: target, act: "reassign" },
    },
  };
}

/**
 * What a task an operation completes says in its notice (wave 7): its name, then that the person's
 * email is held until their code is set, or set again once five wrong tries locked it.
 */
function taskWords(
  requirement: { id: string; name: string },
  person: string,
): NonNullable<AssignmentNotice["requirement"]["task"]> {
  const locked = requirement.id.startsWith(codeLockedId(""));
  return {
    name: requirement.name,
    lead: locked ? accessCode.heldAgain(person) : accessCode.held(person),
    action: accessCode.action,
  };
}

/** The name of the Actor a notice's detail names, with their Party; "Someone" for one the session cannot see. */
const nameOf = async (tx: Tx, actorId: string): Promise<string> =>
  (await actorNames(tx, [actorId]))[actorId] ?? SOMEONE;

/** The name of whoever returned a Case and of the Requirement they returned it from. */
async function returnedContent(
  ctx: OperationContext,
  notice: NoticeRow,
  requirements: Evaluation["requirements"],
): Promise<AssignmentNotice["returned"]> {
  if (notice.kind !== "returned") return undefined;
  const from = notice.detail.from_requirement_id as string;
  const rationale = notice.detail.rationale;
  return {
    byName: await nameOf(ctx.tx, notice.detail.by_actor_id as string),
    fromName: requirements.find((r) => r.id === from)?.name,
    ...(typeof rationale === "string" && rationale ? { rationale } : {}),
  };
}

/** What a notice about a Case says, less whom it is to and its link, and the page it opens. */
type CaseNoticeRead =
  | { drop: DropReason }
  | {
      content:
        | Omit<CommentNotice, keyof Addressed | "link">
        | Omit<DecisionNotice, keyof Addressed | "link">
        | Omit<ViewMatchedNotice, keyof Addressed | "link">
        | Omit<UnattendedNotice, keyof Addressed | "link">;
      page: string;
    };

/**
 * Whether the recipient has read the Case since the notice was recorded: on its page, or in the
 * inbox, read or Done (ADR 0012), as Linear's inbox read stops the email.
 */
const readSince = async (tx: Tx, caseId: string, notice: NoticeRow) =>
  (await one(
    tx,
    sql`SELECT 1 FROM notifications n WHERE n.id = ${notice.id}
          AND (EXISTS (SELECT 1 FROM case_reads r WHERE r.case_id = ${caseId} AND r.actor_id = n.actor_id AND r.read_through >= n.created_at)
            OR EXISTS (SELECT 1 FROM inbox_states s WHERE s.actor_id = n.actor_id AND s.group_key = ${`case:${caseId}`}
                         AND GREATEST(s.read_through, s.done_through) >= n.created_at))`,
  )) !== undefined;

/** Whether the recipient may still read the Case. */
export const mayRead = async (tx: Tx, caseId: string, actorId: string) =>
  (await one(
    tx,
    sql`SELECT r.actor_id FROM ${caseReaders(caseId)} WHERE r.actor_id = ${actorId}`,
  )) !== undefined;

/**
 * The value of the Case's first key fact as `recipient` may read it, which a Member's subject
 * carries beside the title (DECISIONS.md, a member's subject names the item).
 */
async function firstKeyFact(ctx: OperationContext, caseId: string, recipient: string) {
  const loaded = await loadCase(ctx, { caseId });
  const facts = await asActor(ctx.tx, recipient, (inner) => caseFacts(inner, loaded));
  return keyFactsOf(facts, loaded.definition.keyFacts).key[0]?.value;
}

/** The Case's heading with its first key fact as `recipient` reads it, and the path of its page, by its Project's slug. */
async function casePage(ctx: OperationContext, caseId: string, recipient: string) {
  const { projectId, ...heading } = await readCaseHeading(ctx.tx, caseId);
  const project = await one<{ slug: string }>(
    ctx.tx,
    sql`SELECT slug FROM projects WHERE id = ${projectId}`,
  );
  const fact = await firstKeyFact(ctx, caseId, recipient);
  return {
    heading: { ...heading, ...(fact ? { fact } : {}) },
    path: `/projects/${project?.slug}/cases/${caseId}`,
  };
}

/**
 * The Case a notice tells of, while its recipient has not read it since and may still read it:
 * its heading and page; else why the notice is dropped.
 */
async function unreadCase(
  ctx: OperationContext,
  notice: NoticeRow,
): Promise<{ drop: DropReason } | Awaited<ReturnType<typeof casePage>>> {
  const caseId = notice.case_id as string;
  if (await readSince(ctx.tx, caseId, notice)) return { drop: "read" };
  if (!(await mayRead(ctx.tx, caseId, notice.actor_id))) return { drop: "not_eligible" };
  return casePage(ctx, caseId, notice.actor_id);
}

/**
 * Why a decision's notice no longer applies at send time, or what it says and the Case page it
 * opens, at the Requirement decided: dropped once its recipient has read the Case since, and once
 * they can no longer read it; an ended Case still tells.
 */
async function decisionContent(ctx: OperationContext, notice: NoticeRow): Promise<CaseNoticeRead> {
  const shown = await unreadCase(ctx, notice);
  if ("drop" in shown) return shown;
  const { heading, path } = shown;
  const requirementId = String(notice.detail.requirement_id);
  return {
    content: {
      kind: "decided",
      case: heading,
      byName: await nameOf(ctx.tx, notice.detail.by_actor_id as string),
      requirement: String(notice.detail.requirement_name ?? requirementId),
      outcome: String(notice.detail.outcome),
    },
    page: `${path}?${new URLSearchParams({ requirement: requirementId })}`,
  };
}

/**
 * Why a view match's notice no longer applies at send time, or what it says and the case page it
 * opens: dropped once its recipient has read the case since, and once they can no longer read it.
 */
async function viewMatchedContent(
  ctx: OperationContext,
  notice: NoticeRow,
): Promise<CaseNoticeRead> {
  const shown = await unreadCase(ctx, notice);
  if ("drop" in shown) return shown;
  const { heading, path } = shown;
  return {
    content: {
      kind: "view_matched",
      case: heading,
      view: String(notice.detail.what ?? "a view"),
      ...(typeof notice.detail.status === "string" ? { status: notice.detail.status } : {}),
    },
    page: path,
  };
}

/**
 * Why a notice that no one can act on a requirement no longer applies at send time, or what it says
 * and the case page it opens, at the requirement: dropped once someone can act on that requirement,
 * by the verdict the evaluation stored (it may be another of the case's requirements that is still
 * stuck, which has a notice of its own), once the recipient has read the case since, and once they
 * can no longer read it. Why no one can act is read now, as the case list says it.
 */
async function unattendedContent(
  ctx: OperationContext,
  notice: NoticeRow,
): Promise<CaseNoticeRead> {
  const caseId = notice.case_id as string;
  const requirementId = String(notice.detail.requirement_id);
  const still = await one<{ cause: StoredCause | null }>(
    ctx.tx,
    sql`SELECT cr.unattended_cause AS cause
          FROM case_requirements cr JOIN cases c ON c.id = cr.case_id
         WHERE cr.case_id = ${caseId} AND cr.requirement_id = ${requirementId}
           AND cr.unattended_since IS NOT NULL AND c.final_state IS NULL`,
  );
  if (!still?.cause) return { drop: "closed" };
  const shown = await unreadCase(ctx, notice);
  if ("drop" in shown) return shown;
  const { heading, path } = shown;
  return {
    content: {
      kind: "no_one_able",
      case: heading,
      requirement: String(notice.detail.requirement_name ?? requirementId),
      cause: causeSentence(still.cause, await actorNames(ctx.tx, causeActorIds(still.cause))),
    },
    page: `${path}?${new URLSearchParams({ requirement: requirementId })}`,
  };
}

/**
 * Whether a notice still applies by what it tells of, as its own send, the summary that holds it,
 * and the summary's send each read it: a case notice's words and the page it opens, why it is
 * dropped, or undefined where its kind has nothing of its own to check again (an Assignment's is
 * `assignmentDrop`'s). One arm per kind, so a kind added is a type error until it is answered.
 */
export async function noticeStanding(
  ctx: OperationContext,
  notice: NoticeRow,
): Promise<CaseNoticeRead | undefined> {
  const kind = notice.kind;
  switch (kind) {
    case "mentioned":
    case "replied":
    case "commented":
      return commentContent(ctx, notice);
    case "decided":
      return decisionContent(ctx, notice);
    case "view_matched":
      return viewMatchedContent(ctx, notice);
    case "no_one_able":
      return unattendedContent(ctx, notice);
    case "checks_ceiling_raised":
      return managerDrop(ctx, notice);
    case "meeting_invited":
      return meetingDrop(ctx, notice);
    case "delegated":
    case "delegation_ended":
      return delegationDrop(ctx, notice);
    case "assigned":
    case "reassigned":
    case "returned":
    case "overdue":
    case "resent":
    case "reminder":
    case "due_soon":
    case "job_failed":
    case "invited":
    case "digest":
    case "export_ready":
    case "import_done":
    case "self_reminder":
    case "received":
    case "accepted":
      return undefined;
    default:
      // A row of a kind this build does not know, as during a rolling deploy, is named, not misread.
      throw new Error(`This build cannot read a ${String(kind satisfies never)} notice.`);
  }
}

/**
 * Why a notice about a Comment no longer applies at send time, or what it says and the Case page it
 * opens: dropped once the Comment is deleted, once its recipient has read past the notice's own
 * time (an edit's mention is newer than the comment), once a mention is no longer in its text, and
 * once the recipient can no longer read the Case; an ended Case still tells. A reply's mention of
 * its parent's author took the place of `replied`, so edited out it tells them of the reply instead.
 */
async function commentContent(
  ctx: OperationContext,
  notice: NoticeRow,
): Promise<
  { drop: DropReason } | { content: Omit<CommentNotice, keyof Addressed | "link">; page: string }
> {
  const comment = await commentNow(ctx.tx, String(notice.detail.comment_id));
  if (!comment?.body || !comment.case_id) return { drop: "comment_deleted" };
  if (await readSince(ctx.tx, comment.case_id, notice)) return { drop: "read" };
  const mentioned = mentionIds(comment.body);
  let kind = notice.kind as CommentNotice["kind"];
  if (kind === "mentioned" && !mentioned.includes(notice.actor_id)) {
    const parent = await one<{ author_actor_id: string }>(
      ctx.tx,
      sql`SELECT author_actor_id FROM comments WHERE id = ${comment.parent_comment_id}`,
    );
    if (parent?.author_actor_id !== notice.actor_id) return { drop: "not_mentioned" };
    kind = "replied";
  }
  if (!(await mayRead(ctx.tx, comment.case_id, notice.actor_id))) return { drop: "not_eligible" };
  const { heading, path } = await casePage(ctx, comment.case_id, notice.actor_id);
  const names = await actorNames(ctx.tx, mentioned);
  return {
    content: {
      kind,
      case: heading,
      byName: await nameOf(ctx.tx, notice.detail.by_actor_id as string),
      quote: commentPlainText(comment.body, (id) => names[id] ?? SOMEONE),
    },
    page: `${path}?tab=history#comment-${comment.id}`,
  };
}

/** The Organization's sign-in for the recipient, their address filled in, then `returnTo` if any. */
function signInLink(publicUrl: string, recipient: Recipient, returnTo?: string): string {
  const query = new URLSearchParams({
    organization: recipient.organization_slug,
    login_hint: recipient.email,
    ...(returnTo ? { return_to: returnTo } : {}),
  });
  return `${new URL(publicUrl).origin}/auth/sign-in?${query}`;
}

/** A raised ceiling's notice is dropped once its recipient no longer manages the Organization. */
const managerDrop = async (ctx: OperationContext, notice: NoticeRow) =>
  (await holds(ctx.tx, notice.actor_id, "org.manage", null))
    ? undefined
    : { drop: "not_eligible" as const };

/**
 * Withdraws the news, not yet sent, that `from`'s delegation to `to` ended, as an Undo that
 * delegates again within its window does (wave 7, daily-work review B1): the delegate is never told
 * of an end that did not stand, in their Inbox or by email. Answers the delegations whose end was
 * withdrawn, now or by an earlier request inside the window, so an Undo's own delegation, the same
 * again, tells them nothing either.
 */
export async function withdrawDelegationEnded(
  tx: Tx,
  scope: Scope,
  pair: { from: string; to: string },
): Promise<string[]> {
  const withdrawn = await asSystem(tx, scope, (inner) =>
    rows<{ id: string; delegation_id: string }>(
      inner,
      sql`UPDATE notifications SET dropped_at = ${scope.now}, drop_reason = 'withdrawn'
           WHERE kind = 'delegation_ended' AND actor_id = ${pair.to}
             AND detail->>'by_actor_id' = ${pair.from}
             AND sent_at IS NULL AND dropped_at IS NULL AND sealed_message IS NULL
         RETURNING id, detail->>'delegation_id' AS delegation_id`,
    ),
  );
  // Any not yet sent, whatever the clocks say of its window: the send stages it under the same row
  // lock, and a staged one is on its way, so one is withdrawn or sent, never both (review R2-S2). A delegate's open Inbox that
  // may already list one past its window reads again (review R2-S1).
  if (withdrawn.length > 0) {
    const events: OutboundEvent[] = [
      {
        type: "inbox_state.changed",
        subjectId: pair.to,
        projectId: null,
        payload: { actor_id: pair.to, group_keys: withdrawn.map((w) => `notice:${w.id}`) },
        system: true,
      },
    ];
    if (scope.emit) scope.emit(events);
    else await writeEvents(tx, scope, events, eventFollowers);
  }
  // And those an earlier request withdrew inside the window (eow-c C20): an Undo of I'm back sends
  // one delegation at a time, and the first withdraws the news of every end to the same delegate,
  // so each later one still finds the end it undoes and tells them nothing new.
  const earlier = await asSystem(tx, scope, (inner) =>
    rows<{ delegation_id: string }>(
      inner,
      sql`SELECT detail->>'delegation_id' AS delegation_id FROM notifications
           WHERE kind = 'delegation_ended' AND actor_id = ${pair.to}
             AND detail->>'by_actor_id' = ${pair.from} AND drop_reason = 'withdrawn'
             AND dropped_at > ${new Date(scope.now.getTime() - UNDO_HOLD_MS)}`,
    ),
  );
  return [...new Set([...withdrawn, ...earlier].map((w) => w.delegation_id))];
}

/**
 * A delegation's news no longer applies once what it told of changed (wave 7, review B1): that
 * someone is away, once their delegation was revoked or ran out; that they are back, once they
 * delegated to the same person again.
 */
const delegationDrop = async (ctx: OperationContext, notice: NoticeRow) => {
  const id = String(notice.detail.delegation_id ?? "");
  if (notice.kind === "delegated") {
    const d = await one<{ revoked_at: Date | null; ends_at: Date }>(
      ctx.tx,
      sql`SELECT revoked_at, ends_at FROM delegations WHERE id = ${id}`,
    );
    return !d || d.revoked_at || d.ends_at <= ctx.now ? { drop: "closed" as const } : undefined;
  }
  const again = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT d.id FROM delegations d, delegations was
         WHERE was.id = ${id} AND d.from_actor_id = was.from_actor_id AND d.to_actor_id = was.to_actor_id
           AND d.created_at > COALESCE(was.revoked_at, was.created_at)
           AND d.revoked_at IS NULL AND d.ends_at > ${ctx.now}
         LIMIT 1`,
  );
  return again ? { drop: "closed" as const } : undefined;
};

/**
 * A meeting's invitation no longer applies once the meeting is archived or the recipient no longer
 * attends it, and is not sent to one who can no longer read its Case.
 */
const meetingDrop = async (ctx: OperationContext, notice: NoticeRow) => {
  const attends = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT a.id FROM meeting_attendees a JOIN meetings m ON m.id = a.meeting_id
         WHERE a.meeting_id = ${String(notice.detail.meeting_id)} AND a.actor_id = ${notice.actor_id}
           AND m.archived_at IS NULL`,
  );
  if (!attends) return { drop: "closed" as const };
  return (await mayRead(ctx.tx, notice.case_id as string, notice.actor_id))
    ? undefined
    : { drop: "not_eligible" as const };
};

/**
 * An export ready, through sign-in, never the file: only the requester's session downloads it. A
 * list's export opens its own download, which a requester without the exports page reads (wave 7,
 * RL-1); its days and times on the recipient's clock.
 */
async function exportContent(
  ctx: OperationContext,
  notice: NoticeRow,
  recipient: Recipient,
  addressed: Addressed,
): Promise<ExportNotice> {
  const { what, until, said, export_id, read_at } = notice.detail as {
    what: ExportNotice["what"];
    until: string;
    said?: string;
    export_id: string;
    read_at?: string;
  };
  const list = what === "case_list" || what === "record_list";
  const clock = await recipientClock(ctx.tx, recipient.actor_id);
  const url = signInLink(
    ctx.publicUrl,
    recipient,
    list ? `/exports/${export_id}` : "/settings/exports",
  );
  return {
    kind: "export_ready",
    ...addressed,
    what,
    ...(said ? { said } : {}),
    ...(read_at ? { readAt: new Date(read_at) } : {}),
    until: new Date(until),
    ...(clock?.time_zone ? { zone: clock.time_zone } : {}),
    ...(clock ? { timeFormat: clock.time_format } : {}),
    link: { url },
  };
}

/**
 * A notice to an Organization's Member about no Case, which opens through sign-in: an invitation,
 * from whoever sent it; the raised check ceiling, opening the Organization's settings (A); an
 * export ready, opening the exports (wave 7); or a delegation to the recipient, opening My work
 * (wave 7, D-5), its sentence as it was recorded.
 */
async function organizationContent(
  ctx: OperationContext,
  notice: NoticeRow,
  recipient: Recipient,
  addressed: Addressed,
): Promise<
  | InvitationNotice
  | CeilingNotice
  | MeetingInvitationNotice
  | ExportNotice
  | ImportNotice
  | DelegationNotice
  | undefined
> {
  if (notice.kind === "meeting_invited")
    return meetingInvitationContent(ctx, notice, recipient, addressed);
  if (notice.kind === "export_ready") return exportContent(ctx, notice, recipient, addressed);
  if (notice.kind === "import_done") {
    // Through sign-in to the import's page, where its rows and its Undo are (R2-S4).
    const { import_id, said, file_name, applied } = notice.detail as {
      import_id: string;
      said: string;
      file_name: string;
      applied: boolean;
    };
    return {
      kind: notice.kind,
      ...addressed,
      said,
      fileName: file_name,
      applied,
      link: { url: signInLink(ctx.publicUrl, recipient, `/imports/${import_id}`) },
    };
  }
  if (notice.kind === "delegated" || notice.kind === "delegation_ended") {
    const { what, by_actor_id } = notice.detail as { what: string; by_actor_id: string };
    const url = signInLink(ctx.publicUrl, recipient, "/work");
    const from = await nameOf(ctx.tx, by_actor_id);
    return { kind: notice.kind, ...addressed, from, sentence: what, link: { url } };
  }
  if (notice.kind === "checks_ceiling_raised") {
    const { from, to } = notice.detail as Pick<CeilingNotice, "from" | "to">;
    const url = signInLink(ctx.publicUrl, recipient, "/settings/organization");
    return { kind: notice.kind, ...addressed, from, to, link: { url } };
  }
  if (notice.kind !== "invited") return undefined;
  const by = notice.detail.by_actor_id as string | undefined;
  return {
    kind: "invited",
    ...addressed,
    inviterName: by ? await nameOf(ctx.tx, by) : null,
    link: { url: signInLink(ctx.publicUrl, recipient) },
  };
}

/**
 * A recipient's clock, as every notice's date and time are said: their own zone, else their
 * Organization's calendar zone, never UTC unasked, and their time format; an export's last day is
 * the day the app shows (clarity critique, lists).
 */
async function recipientClock(tx: Tx, actorId: string) {
  return one<{ time_zone: string | null; time_format: "24h" | "12h" }>(
    tx,
    sql`SELECT COALESCE(m.time_zone, s.calendar_time_zone) AS time_zone, m.time_format
          FROM members m LEFT JOIN organization_settings s ON s.organization_id = m.organization_id
         WHERE m.actor_id = ${actorId}`,
  );
}

/**
 * A meeting's invitation as it is sent: the meeting as it stands, unless it was archived, through
 * sign-in to its page, with the notice that was in force when the invitation was made.
 */
async function meetingInvitationContent(
  ctx: OperationContext,
  notice: NoticeRow,
  recipient: Recipient,
  addressed: Addressed,
): Promise<MeetingInvitationNotice> {
  const meetingId = String(notice.detail.meeting_id);
  const meeting = await one<{ title: string; starts_at: Date }>(
    ctx.tx,
    sql`SELECT title, starts_at FROM meetings WHERE id = ${meetingId}`,
  );
  const { heading, path } = await casePage(ctx, notice.case_id as string, notice.actor_id);
  // On the invitee's clock: their zone and time format (wave 7, review S11).
  const clock = await recipientClock(ctx.tx, recipient.actor_id);
  return {
    kind: "meeting_invited",
    ...addressed,
    case: heading,
    byName: await nameOf(ctx.tx, notice.detail.by_actor_id as string),
    title: meeting?.title ?? "",
    when: meeting
      ? formatDateTime(meeting.starts_at, clock?.time_zone ?? undefined, clock?.time_format)
      : "",
    notice: String(notice.detail.notice_text ?? ""),
    link: { url: signInLink(ctx.publicUrl, recipient, `${path}/meetings/${meetingId}`) },
  };
}

/** What a held notice about a Case says: the summary words only these. */
type HeldContent = Extract<
  Extract<CaseNoticeRead, { content: unknown }>["content"],
  { kind: HeldNoticeKind }
>;
const isHeld = (c: { kind: NoticeKind }): c is HeldContent =>
  (heldNoticeKinds as readonly NoticeKind[]).includes(c.kind);

/**
 * A held notice's line in the summary: who wrote what, its first words; or a decision in the
 * engine's sentence, as the inbox words it.
 */
const digestLine = (c: HeldContent) => {
  if (c.kind === "decided")
    return inboxReason("decided", { by: c.byName, outcome: c.outcome, requirement: c.requirement });
  if (c.kind === "view_matched")
    return inboxReason("view_matched", { what: c.view, status: c.status });
  const said = c.quote.join(" ");
  const words = said.length > 140 ? `${said.slice(0, 140).replace(/\s+\S*$/, "")}…` : said;
  return commentNotice.summaryLine(c.kind, c.byName, words);
};

/**
 * What a summary's line tells of, for its subject: every held kind but a raised ceiling, which the
 * summary tells apart, so a held kind added is a type error here until the summary can tell of it.
 */
const newsOf: Record<
  Exclude<HeldNoticeKind, "checks_ceiling_raised">,
  DigestNotice["news"][number]
> = {
  mentioned: "comments",
  replied: "comments",
  commented: "comments",
  decided: "decisions",
  view_matched: "view matches",
};

/**
 * What the summary says, read again as it is sent: each notice it covers, checked as its own send
 * would check it, a case's under the case in the order they came, and a raised ceiling apart.
 * Dropped as the last of them was when none still applies.
 */
async function digestContent(
  ctx: OperationContext,
  notice: NoticeRow,
  recipient: Recipient,
  addressed: Addressed,
): Promise<{ drop: DropReason } | { content: DigestNotice }> {
  const covered = await rows<NoticeRow>(
    ctx.tx,
    sql`SELECT ${noticeColumns} FROM notifications WHERE id = ANY(${uuidArray(notice.detail.notification_ids as string[])})
         ORDER BY created_at, id`,
  );
  const cases = new Map<string, DigestNotice["cases"][number]>();
  const ceilings: DigestNotice["ceilings"] = [];
  const news = new Set<DigestNotice["news"][number]>();
  let dropped: DropReason = "read";
  for (const item of covered) {
    const read = await noticeStanding(ctx, item);
    if (read && "drop" in read) {
      dropped = read.drop;
      continue;
    }
    if (item.kind === "checks_ceiling_raised") {
      ceilings.push({
        ...(item.detail as Pick<CeilingNotice, "from" | "to">),
        link: { url: signInLink(ctx.publicUrl, recipient, "/settings/organization") },
      });
      continue;
    }
    // The summary holds only held kinds (`notifications_held_check`).
    if (!read || !isHeld(read.content))
      throw new Error(`A summary cannot tell of a ${item.kind} notice.`);
    const key = item.case_id as string;
    const group = cases.get(key) ?? {
      case: read.content.case,
      lines: [],
      link: { url: signInLink(ctx.publicUrl, recipient, read.page) },
    };
    group.lines.push(digestLine(read.content));
    news.add(newsOf[read.content.kind]);
    cases.set(key, group);
  }
  if (cases.size === 0 && ceilings.length === 0) return { drop: dropped };
  return {
    content: {
      kind: "digest",
      ...addressed,
      cases: [...cases.values()],
      // Comments first, whichever came first, so the subject reads the same each day.
      news: (["comments", "decisions", "view matches"] as const).filter((n) => news.has(n)),
      ceilings,
      link: { url: signInLink(ctx.publicUrl, recipient, "/work") },
    },
  };
}

/**
 * Renders the notice and stages it to send once this transaction commits (outbox.ts). A notice
 * threads with its Case's, or with `mail.thread`; `mail` also carries a participant's sender name and
 * reply address (2). Its `Message-ID` is the notice's own, the same on every try, since a try sends
 * the staged message whose link already holds.
 */
async function deliver(
  ctx: OperationContext,
  notice: NoticeRow,
  recipient: Recipient,
  content: NoticeContent,
  mail: {
    thread?: string;
    fromName?: string;
    replyTo?: { address: string; name: string };
    /** The emailed link it carries, checked for opening when it expires (delivery.ts). */
    link?: { id: string; expiresAt: Date };
  } = {},
): Promise<Outgoing> {
  const member = !("participant" in content);
  // Where a Member changes what they are emailed, on the kinds that have a setting (ET-7).
  const settings =
    member && settingKinds.includes(notice.kind)
      ? { settingsUrl: signInLink(ctx.publicUrl, recipient, "/settings/notifications") }
      : {};
  const rendered = renderNotice({ ...content, ...settings });
  const host = hostOf(ctx.publicUrl);
  const about = mail.thread ?? (notice.case_id ? `case-${notice.case_id}` : undefined);
  const anchor = about ? `<${about}@${host}>` : undefined;
  // A later notice in a thread replies to its first, as one conversation in every client: a
  // Member's, and a participant's of the same ask (owner, 22 October).
  const root = await threadRoot(ctx, notice);
  const subject = replySubject(root, headerText(rendered.subject));
  const replyTo = root ? `<${root.id}@${host}>` : anchor;
  await ctx.tx.execute(sql`UPDATE notifications SET subject = ${subject} WHERE id = ${notice.id}`);
  const message = {
    reference: noticeReference(ctx.session.organizationId, notice.id),
    to: [{ address: recipient.email, name: headerText(recipient.display_name) }],
    ...rendered,
    subject,
    headers: {
      "Message-ID": `<${notice.id}@${host}>`,
      ...(member
        ? await unsubscribeHeaders(ctx, {
            organizationId: ctx.session.organizationId,
            actorId: recipient.actor_id,
            kind: notice.kind,
          })
        : {}),
      ...(replyTo
        ? {
            References: [anchor, root ? replyTo : undefined].filter(Boolean).join(" "),
            "In-Reply-To": replyTo,
          }
        : {}),
    },
    ...(mail.fromName ? { fromName: headerText(mail.fromName) } : {}),
    ...(mail.replyTo
      ? { replyTo: { address: mail.replyTo.address, name: headerText(mail.replyTo.name) } }
      : {}),
  };
  const link = mail.link ? { id: mail.link.id, expiresAt: mail.link.expiresAt } : undefined;
  return stage(ctx, notice.id, { message, ...(link ? { link } : {}) });
}

/** The kinds of notice whose footer links to the Member's notification settings (ET-7). */
const settingKinds: readonly NoticeKind[] = [...heldNoticeKinds, "digest"];

/** Acknowledgements OfRecord raises about a case, which reply in its conversation rather than start one. */
const raisedPrefixes = [
  RAISED_REQUIREMENT_PREFIX,
  DELIVERY_REQUIREMENT_PREFIX,
  "access-code-",
  CANT_PREFIX,
];

/**
 * A notice's subject: its own, or, threaded under `root`, a reply to the root's, whose own subject
 * it takes, never the reply's: a Member's ask says what it asks ("Approve: …") where a decision
 * does not, and a client threads by the subject as well as by In-Reply-To.
 */
const replySubject = (root: { subject: string } | undefined, own: string) =>
  root ? `Re: ${root.subject.replace(/^(Re: )+/, "")}` : own;

/**
 * The first notice of the thread a Member's notice belongs to, which it replies to (wave 7;
 * DECISIONS.md, a member's subject names the item), as DocuSign's request is one conversation: an
 * ask's own notices (its reminders, its Return, its new link) thread with the ask's first email; a
 * comment, a decision, an acknowledgement OfRecord raised, and every other notice about the case
 * thread with the first email the recipient had about the case. None for the first, which keeps its
 * own subject.
 *
 * The first is the earliest made before this one that was emailed or is due to be: made, by the id,
 * a UUIDv7 drawn as the notice is recorded (`created_at` can be moved past an inbox mark), so two
 * sent at once by the worker's parallel slots or a backlog thread the same way whichever sends
 * first. One due but not yet sent is staged first, in this transaction, as its own job would stage
 * it, so the reply answers an email that goes, with its subject; one dropped meanwhile, read or
 * turned off, hands its place to the next. Failing any, it is the earliest already emailed, made
 * after this one, as a decision sent while this comment's wait ran.
 */
async function threadRoot(
  ctx: OperationContext,
  notice: NoticeRow,
): Promise<{ id: string; subject: string } | undefined> {
  if (!notice.case_id || notice.kind === "digest") return undefined;
  const thread = await threadOf(ctx, notice);
  const passed: string[] = [];
  for (;;) {
    const first = await one<{ id: string; subject: string | null }>(
      ctx.tx,
      sql`SELECT n.id, n.subject FROM notifications n ${thread.join}
           WHERE ${thread.where} AND n.id < ${notice.id} AND NOT (n.id = ANY(${uuidArray(passed)}))
             AND (n.subject IS NOT NULL OR (n.sent_at IS NULL AND n.dropped_at IS NULL
               AND n.send_after <= ${ctx.now} AND EXISTS (SELECT 1 FROM jobs j
                 WHERE j.key = 'notification:' || n.id::text AND j.completed_at IS NULL)))
           ORDER BY n.id LIMIT 1`,
    );
    if (!first) break;
    if (first.subject !== null) return { id: first.id, subject: first.subject };
    await prepareNotice(ctx, first.id);
    const staged = await one<{ subject: string | null }>(
      ctx.tx,
      sql`SELECT subject FROM notifications WHERE id = ${first.id}`,
    );
    if (staged?.subject) return { id: first.id, subject: staged.subject };
    passed.push(first.id);
  }
  return one<{ id: string; subject: string }>(
    ctx.tx,
    sql`SELECT n.id, n.subject FROM notifications n ${thread.join}
         WHERE ${thread.where} AND n.id <> ${notice.id} AND n.subject IS NOT NULL
         ORDER BY n.id LIMIT 1`,
  );
}

/** Which notices share `notice`'s thread: its recipient's of the same ask, else of the same case. */
async function threadOf(ctx: OperationContext, notice: NoticeRow) {
  const ask = notice.assignment_id
    ? await one<{ case_requirement_id: string; requirement_id: string }>(
        ctx.tx,
        sql`SELECT a.case_requirement_id, cr.requirement_id FROM assignments a
              JOIN case_requirements cr ON cr.id = a.case_requirement_id WHERE a.id = ${notice.assignment_id}`,
      )
    : undefined;
  return ask && !raisedPrefixes.some((p) => ask.requirement_id.startsWith(p))
    ? {
        join: sql`JOIN assignments a ON a.id = n.assignment_id`,
        where: sql`n.actor_id = ${notice.actor_id} AND a.case_requirement_id = ${ask.case_requirement_id}`,
      }
    : {
        join: sql``,
        where: sql`n.actor_id = ${notice.actor_id} AND n.case_id = ${notice.case_id}`,
      };
}

/** The link an Assignment's notice carries, minted for its recipient as the notice is sent. */
const freshLink = (
  ctx: OperationContext,
  notice: NoticeRow,
  assignmentId: string,
  projectId: string,
) =>
  issueMagicLink(ctx.tx, scopeOf(ctx), {
    actorId: notice.actor_id,
    assignmentId,
    projectId,
    publicUrl: ctx.publicUrl,
    notificationId: notice.id,
  });

/**
 * An External Participant's notice (2; docs/api-surface.md, Notices): only of an open Assignment of
 * theirs, and dropped where the deployment sends them no links. It comes from "{Organization} via
 * OfRecord", its replies go to the Member who invited them while they are active, it threads per
 * Requirement, and their first notice introduces who added them, of several at once the one due first.
 */
async function sendToParticipant(
  ctx: OperationContext,
  notice: NoticeRow,
  recipient: Recipient,
  checked: Checked | undefined,
): Promise<DropReason | Outgoing> {
  if (!ctx.defaults.external_participant_links) return "external_off";
  if (!checked || !notice.assignment_id) return "not_eligible";
  const party = (await participantParties(ctx.tx, [recipient.actor_id])).get(recipient.actor_id);
  const inviter = await inviterOf(ctx.tx, recipient.actor_id);
  // One notice to a participant at a time, so two sent at once never both introduce them. A receipt
  // or a result introduces no one, so it never counts as having told them (wave 7, O21). The
  // introduction rides the one due first among those sent and those still waiting, a deadline
  // before none, so notices held and sent together introduce on the nearest ask, in any order.
  await lockTx(ctx.tx, "participant-notice", recipient.actor_id);
  const told = await one(
    ctx.tx,
    sql`WITH mine AS (SELECT COALESCE(due_at, 'infinity') AS due FROM assignments WHERE id = ${notice.assignment_id})
        SELECT 1 FROM notifications n JOIN assignments a ON a.id = n.assignment_id, mine
         WHERE n.actor_id = ${recipient.actor_id} AND n.id <> ${notice.id}
           AND n.kind NOT IN ('received', 'accepted')
           AND (n.sent_at IS NOT NULL OR (n.dropped_at IS NULL AND a.status = 'open'))
           AND (COALESCE(a.due_at, 'infinity') < mine.due
             OR (COALESCE(a.due_at, 'infinity') = mine.due AND (n.sent_at IS NOT NULL OR n.id < ${notice.id})))
         LIMIT 1`,
  );
  // A Requirement that asks for an access code waits for one: no link goes out before it exists,
  // and whoever the case is for is asked to set it (wave 7; email/access-codes.ts).
  const asksCode = requiresAccessCode(await loadRequirementSpec(ctx.tx, checked.caseRequirementId));
  if (asksCode && !(await currentCode(ctx.tx, checked.loaded.row.id, recipient.actor_id))) {
    await queueAskForCode(ctx.tx, scopeOf(ctx), checked.loaded.row.id, recipient.actor_id);
    return "access_code_unset";
  }
  const link = await freshLink(ctx, notice, notice.assignment_id, checked.projectId);
  const { requirement, returned } = await participantAsk(ctx, notice, checked, recipient.actor_id);
  const content: ParticipantNotice = {
    kind: notice.kind as ParticipantNotice["kind"],
    ...addressedTo(recipient),
    participant: {
      party: party?.name ?? null,
      inviter: inviter?.display_name ?? null,
      introduce: !told,
    },
    case: await participantHeading(ctx.tx, checked.loaded.row.id, recipient.actor_id),
    requirement: {
      ...requirement,
      // The page asks for a code given another way; the notice says so and never carries it (wave 7).
      ...(asksCode ? { accessCode: true as const } : {}),
    },
    ...(returned ? { returned } : {}),
    link: { url: link.url, expiresAt: link.expiresAt },
  };
  return deliver(ctx, notice, recipient, content, {
    link,
    thread: `requirement-${checked.caseRequirementId}`,
    fromName: `${recipient.organization_short} via OfRecord`,
    ...(inviter ? { replyTo: { address: inviter.email, name: inviter.display_name } } : {}),
  });
}

/**
 * A receipt's or a result's content, read as its notice is sent: their Party and inviter, the Case
 * as their page names it, what was asked, and for a receipt the files they sent toward it (their own
 * only), their note, and when.
 */
async function participantResultContent(
  ctx: OperationContext,
  notice: { case_id: string | null; kind: string; detail: Record<string, unknown> },
  recipient: Recipient,
  addressed: Addressed,
): Promise<ParticipantResultNotice | undefined> {
  const requirementId = notice.detail.requirement_id as string | undefined;
  const sentId = (notice.detail.sent_decision_id ?? notice.detail.decision_id) as
    | string
    | undefined;
  if (!notice.case_id || !requirementId || !sentId) return undefined;
  const loaded = await loadCase(ctx, { caseId: notice.case_id });
  const spec = RequirementCatalog.of(loaded.definition, loaded.state.changes).spec(requirementId);
  if (!spec) return undefined;
  const condition = loaded.state.changes.some(
    (c) => c.kind === "added" && c.requirementId === requirementId && c.origin === "condition",
  );
  const asked: ParticipantAsk = condition
    ? "condition"
    : spec.kind === "acknowledgement"
      ? "acknowledgement"
      : "submission";
  const party = (await participantParties(ctx.tx, [recipient.actor_id])).get(recipient.actor_id);
  const inviter = await inviterOf(ctx.tx, recipient.actor_id);
  const sent =
    notice.kind === "received" ? await sentWith(ctx.tx, sentId, recipient.actor_id) : undefined;
  const zone = loaded.state.calendar?.timeZone;
  return {
    kind: notice.kind as ParticipantResultNotice["kind"],
    ...addressed,
    participant: { party: party?.name ?? null, inviter: inviter?.display_name ?? null },
    case: await participantHeading(ctx.tx, notice.case_id, recipient.actor_id),
    requirement: { name: spec.name, asked },
    ...(typeof notice.detail.condition === "string" ? { condition: notice.detail.condition } : {}),
    ...(sent
      ? {
          sent: {
            files: sent.files,
            ...(sent.note ? { note: sent.note } : {}),
            at: formatDateTime(sent.at, zone),
          },
        }
      : {}),
  };
}

/** The files a participant's Decision cited that they added, by the name of the version sent, its note, and when. */
async function sentWith(tx: Tx, decisionId: string, actorId: string) {
  const d = await one<{ rationale: string | null; occurred_at: Date; evidence_ids: string[] }>(
    tx,
    sql`SELECT rationale, occurred_at, evidence_ids FROM decisions WHERE id = ${decisionId}`,
  );
  if (!d) return undefined;
  const files = await rows<{ original_name: string }>(
    tx,
    sql`SELECT dv.original_name FROM evidence e
          JOIN document_versions dv ON dv.id = e.document_version_id
          JOIN case_history h ON h.id = e.history_id
         WHERE e.id = ANY(${uuidArray(d.evidence_ids)}) AND h.actor_id = ${actorId}
         ORDER BY e.created_at, e.id`,
  );
  return {
    files: files.map((f) => f.original_name),
    note: d.rationale,
    at: new Date(d.occurred_at),
  };
}

/**
 * What a participant's notice says is asked (wave 7, outside O1 to O4): the ask, its due day as a
 * sentence and for the subject, the documents it asks for, each still needed or received, and on a
 * Return its reason and the asks they can answer.
 */
async function participantAsk(
  ctx: OperationContext,
  notice: NoticeRow,
  checked: Checked,
  actorId: string,
): Promise<{
  requirement: ParticipantNotice["requirement"];
  returned?: ParticipantNotice["returned"];
}> {
  const { name, due, overdue, condition } = checked.requirement;
  const evaluated = checked.requirements.find((r) => r.id === checked.requirementId);
  const spec = await loadRequirementSpec(ctx.tx, checked.caseRequirementId);
  const order = (spec?.requires?.documents ?? []).map((d) => d.type);
  const documents = (evaluated?.evidence.accepts ?? [])
    .filter((t) => order.includes(t.slug))
    .sort((a, b) => order.indexOf(a.slug) - order.indexOf(b.slug))
    .map((t) => ({ name: t.name, missing: t.missing }));
  const back =
    notice.kind === "returned" && evaluated
      ? await returnedTo(
          ctx.tx,
          checked.loaded,
          { requirementId: checked.requirementId, actorId },
          evaluated.status,
        )
      : null;
  const zone = checked.loaded.state.calendar?.timeZone;
  const short = evaluated?.dueAt
    ? `due ${dueShort(new Date(evaluated.dueAt), !!evaluated.dueOn, zone, ctx.now)}`
    : undefined;
  const kind = evaluated?.kind === "acknowledgement" ? "acknowledgement" : "submission";
  const asked: ParticipantAsk = condition ? "condition" : kind;
  return {
    requirement: {
      name,
      asked,
      ...(due ? { due } : {}),
      ...(short ? { dueShort: short } : {}),
      ...(overdue ? { overdue } : {}),
      ...(documents.length ? { documents } : {}),
    },
    ...(back ? { returned: { reason: back.reason, asks: back.asks.map((a) => a.text) } } : {}),
  };
}

/** Whom a notice is to: the recipient's name and their Organization's. */
const addressedTo = (r: Recipient): Addressed => ({
  recipientName: r.display_name,
  organizationName: r.organization,
});

/**
 * Stages a participant's receipt or result (wave 7, outside O21) while they are still an enabled
 * participant and links go to them, else drops it. It replies in the ask's thread.
 */
async function sendParticipantResult(ctx: OperationContext, notice: NoticeRow) {
  const [recipient] = await recipientsIn(ctx.tx, [notice.actor_id], ["active"], true);
  if (recipient?.kind !== "external_participant") return dropNotices(ctx, [notice.id], "no_email");
  if (!ctx.defaults.external_participant_links)
    return dropNotices(ctx, [notice.id], "external_off");
  const content = await participantResultContent(ctx, notice, recipient, addressedTo(recipient));
  if (!content) return dropNotices(ctx, [notice.id], "closed");
  const inviter = await inviterOf(ctx.tx, recipient.actor_id);
  const caseRequirement = notice.assignment_id
    ? await one<{ case_requirement_id: string }>(
        ctx.tx,
        sql`SELECT case_requirement_id FROM assignments WHERE id = ${notice.assignment_id}`,
      )
    : undefined;
  return deliver(ctx, notice, recipient, content, {
    ...(caseRequirement ? { thread: `requirement-${caseRequirement.case_requirement_id}` } : {}),
    fromName: `${recipient.organization_short} via OfRecord`,
    ...(inviter ? { replyTo: { address: inviter.email, name: inviter.display_name } } : {}),
  });
}

/** Stages a summary to its recipient while they are an active Member, else drops it. */
async function sendDigest(ctx: OperationContext, notice: NoticeRow) {
  const [recipient] = await activeMembers(ctx.tx, [notice.actor_id]);
  const built = recipient
    ? await digestContent(ctx, notice, recipient, addressedTo(recipient))
    : { drop: "no_email" as const };
  if ("drop" in built) return dropNotices(ctx, [notice.id], built.drop);
  return deliver(ctx, notice, recipient as Recipient, built.content);
}

/** The notices of an Assignment that also send its approval card (ADR 0014). */
const cardKinds: readonly NoticeKind[] = ["assigned", "reassigned", "returned"];

/** An Assignment notice that still applies, as `assignmentDrop` answers it. */
type Checked = Exclude<Awaited<ReturnType<typeof assignmentDrop>>, { drop: DropReason }>;

/**
 * A Member's notice: of the Organization, a comment's or a decision's through sign-in, an
 * Assignment's with a fresh emailed link (and its approval card where they connected Teams or
 * Slack), or a job's failure.
 */
async function memberNotice(
  ctx: OperationContext,
  notice: NoticeRow,
  recipient: Recipient,
  checked: Checked | undefined,
  commented: CaseNoticeRead | undefined,
): Promise<{ content: NoticeContent; link?: { id: string; expiresAt: Date } }> {
  const addressed = addressedTo(recipient);
  const toOrganization = await organizationContent(ctx, notice, recipient, addressed);
  if (toOrganization) return { content: toOrganization };
  if (commented && !("drop" in commented)) {
    // Through sign-in, since a comment or a decision is not an Assignment and carries no emailed link.
    const link = { url: signInLink(ctx.publicUrl, recipient, commented.page) };
    return { content: { ...addressed, ...commented.content, link } };
  }
  if (checked && notice.assignment_id && notice.kind !== "job_failed") {
    return assignmentNotice(ctx, notice, { addressed, recipient }, checked, notice.assignment_id);
  }
  const failedOn =
    notice.kind === "job_failed" && notice.case_id
      ? await noticeCase(ctx.tx, await loadCase(ctx, { caseId: notice.case_id }), notice.actor_id)
      : undefined;
  const failure = notice.detail.said
    ? { said: notice.detail.said as string }
    : { what: notice.detail.what as string, attempts: notice.detail.attempts as number };
  return {
    content: { kind: "job_failed", ...addressed, ...(failedOn ? { case: failedOn } : {}), failure },
  };
}

/**
 * An Assignment's notice with a fresh link; the approval card goes to Teams or Slack beside the
 * email, where the person connected an account, and in a boundary's Teams a notification that opens
 * OfRecord's tab there.
 */
async function assignmentNotice(
  ctx: OperationContext,
  notice: NoticeRow,
  { addressed, recipient }: { addressed: Addressed; recipient: Recipient },
  checked: Checked,
  assignmentId: string,
) {
  const platforms = Object.keys(ctx.ports.chat ?? {});
  const { task } = checked.requirement;
  // A task an operation completes has no card to decide on (wave 7).
  if (platforms.length && cardKinds.includes(notice.kind) && !task)
    await queueCardPost(ctx.tx, scopeOf(ctx), {
      assignmentId,
      actorId: notice.actor_id,
      platforms,
    });
  // Its link goes through sign-in to the task on the case, since a forwarded link never sets a
  // code (docs/security.md, the access code); any other carries an emailed link.
  const link = task ? undefined : await freshLink(ctx, notice, assignmentId, checked.projectId);
  const opens = task?.opens
    ? new URLSearchParams({ requirement: task.opens.requirementId, act: task.opens.act })
    : new URLSearchParams({ requirement: checked.requirementId });
  const url = task
    ? signInLink(
        ctx.publicUrl,
        recipient,
        `${(await casePage(ctx, checked.loaded.row.id, notice.actor_id)).path}?${opens}`,
      )
    : (link as { url: string }).url;
  const returned = await returnedContent(ctx, notice, checked.requirements);
  const content: AssignmentNotice = {
    // An Assignment's notice, as the database's check holds: no comment kind names one.
    kind: notice.kind as AssignmentNotice["kind"],
    ...addressed,
    case: await noticeCase(ctx.tx, checked.loaded, notice.actor_id),
    requirement: checked.requirement,
    link: link ? { url, expiresAt: link.expiresAt } : { url },
    ...(returned ? { returned } : {}),
    ...(notice.detail.escalated === true ? { escalated: true } : {}),
    ...(notice.detail.fallback === true ? { fallback: true } : {}),
    ...(notice.kind === "reminder" && typeof notice.detail.by_actor_id === "string"
      ? { remindedBy: await nameOf(ctx.tx, notice.detail.by_actor_id) }
      : {}),
    ...(typeof notice.detail.aside_by_actor_id === "string"
      ? { asideBy: await nameOf(ctx.tx, notice.detail.aside_by_actor_id) }
      : {}),
  };
  return link ? { content, link } : { content };
}

/**
 * Checks one notice and stages its message, in a transaction that commits before the message is
 * sent. The row is locked and a notice already sent or dropped is left alone, so a retried or
 * repeated job sends once; a notice staged by an earlier try is sent as it was staged. Otherwise an
 * Assignment notice is re-checked and dropped when the Case ended, the Assignment closed, or the
 * recipient is no longer asked or permitted, a comment's and a raised ceiling's likewise, and an
 * Assignment notice carries a fresh link. Every notice of a Case shares one thread.
 */
async function prepareNotice(ctx: OperationContext, id: string): Promise<Outgoing | undefined> {
  const notice = await one<NoticeRow>(
    ctx.tx,
    sql`SELECT ${noticeColumns} FROM notifications WHERE id = ${id} FOR UPDATE`,
  );
  if (!notice || notice.sent_at || notice.dropped_at) return undefined;
  const already = await staged(ctx, notice.id);
  if (already) return already;
  if (notice.kind === "digest") return (await sendDigest(ctx, notice)) ?? undefined;
  if (notice.kind === "received" || notice.kind === "accepted")
    return (await sendParticipantResult(ctx, notice)) ?? undefined;
  const ready = await stillApplies(ctx, notice);
  // A news held for Undo shows in the Inbox from now, unless it no longer stands (review R2-S1).
  if (held(notice.kind) && !("drop" in ready && ready.drop === "closed"))
    await announce(ctx.tx, scopeOf(ctx), [notice]);
  const out =
    "drop" in ready
      ? ready.drop
      : ready.recipient.kind === "external_participant"
        ? await sendToParticipant(ctx, notice, ready.recipient, ready.checked)
        : await toMember(ctx, notice, ready);
  if (typeof out !== "string") return out;
  await dropNotices(ctx, [notice.id], out);
  return undefined;
}

type Applies = Exclude<Awaited<ReturnType<typeof stillApplies>>, { drop: DropReason }>;

/** Stages a Member's notice. */
async function toMember(ctx: OperationContext, notice: NoticeRow, ready: Applies) {
  const { content, link } = await memberNotice(
    ctx,
    notice,
    ready.recipient,
    ready.checked,
    ready.commented,
  );
  return deliver(ctx, notice, ready.recipient, content, link ? { link } : {});
}

/**
 * Whether a notice still applies at send time, and to whom: its Assignment still asks them, its
 * comment or decision still reaches them, they are still a Member (an invited Member who signed in
 * before the job ran is active and is still invited) or a participant, and their address takes it.
 */
async function stillApplies(ctx: OperationContext, notice: NoticeRow) {
  const checked = notice.assignment_id ? await assignmentDrop(ctx, notice) : undefined;
  if (checked && "drop" in checked) return { drop: checked.drop };
  const commented = await noticeStanding(ctx, notice);
  if (commented && "drop" in commented) return { drop: commented.drop };
  const [recipient] = await recipientsIn(
    ctx.tx,
    [notice.actor_id],
    notice.kind === "invited" ? ["invited", "active"] : ["active"],
    true,
  );
  if (!recipient) return { drop: "no_email" as const };
  if (await addressSuppresses(ctx.tx, recipient.email, notice.kind)) {
    return { drop: "address_suppressed" as const };
  }
  return { checked, commented, recipient };
}

/**
 * Takes the lock on a notice's thread before its send locks the notice's row, so the sends of one
 * thread run one at a time. Two at once each hold their own row while staging an earlier one
 * (`threadRoot`), and a third passing over a dropped first could wait on the second while the
 * second waits on the first, which the third holds: a deadlock. Keyed by the recipient and the case,
 * which covers both a case's thread and each of its asks', so two threads that can stage the same
 * notice share it. A digest, or a notice without a case, threads with none and takes no lock.
 */
async function lockThread(ctx: OperationContext, id: string) {
  const notice = await one<{ actor_id: string; case_id: string | null; kind: string }>(
    ctx.tx,
    sql`SELECT actor_id, case_id, kind FROM notifications WHERE id = ${id}`,
  );
  if (!notice?.case_id || notice.kind === "digest") return;
  await lockTx(ctx.tx, "notice-thread", `${notice.actor_id}:${notice.case_id}`);
}

/**
 * Sends one notice from its outbox (outbox.ts): checked and staged in one transaction, sent through
 * the email port once that commits, and recorded in another. A send whose record is lost runs again
 * and sends the staged message as it was, the same link and `Message-ID`.
 */
export const sendNotification = defineJobKind({
  name: SEND_NOTIFICATION_JOB,
  failure: null,
  quiet: "A notice that cannot be sent is audited: raising it would mail again.",
  payload: z.object({ notification_id: z.string() }),
  key: (p) => `notification:${p.notification_id}`,
  maxAttempts: 5,
  leaseSeconds: 60,
  async perform(job, worker) {
    const id = job.payload.notification_id;
    const outgoing = await worker.transaction(async (ctx) => {
      await lockThread(ctx, id);
      return prepareNotice(ctx, id);
    });
    if (!outgoing) return;
    const sent = await worker.deps.ports.email.send(outgoing.message);
    await worker.transaction((ctx) => recordSend(ctx, id, outgoing, sent));
  },
});
