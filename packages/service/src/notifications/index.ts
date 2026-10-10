import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import type { notificationDropReasons, notificationKinds } from "@ofrecord/db/schema";
import { type CaseState, evaluate, parseDay } from "@ofrecord/engine";
import type { Evaluation } from "@ofrecord/schemas";
import { commentPlainText, mentionIds } from "@ofrecord/schemas/comment-markdown";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { issueMagicLink, linkBySecret } from "../auth/magic-links.ts";
import { caseReaders } from "../cases/eligibility.ts";
import { type LoadedCase, loadCase } from "../cases/load-state.ts";
import { caseFacts, readCaseHeading } from "../cases/summary.ts";
import { commentNow } from "../comments/reads.ts";
import { defineJobKind } from "../jobs/define.ts";
import { type ActiveMember, actorNames, membersIn } from "../members.ts";
import { asActor, holds, systemActorOf } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { type Scope, scopeOf } from "../scope.ts";
import { one, rows, type Tx, withSession } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import {
  type Addressed,
  type AssignmentNotice,
  type CeilingNotice,
  type CommentNotice,
  type InvitationNotice,
  type NoticeCase,
  type NoticeContent,
  renderNotice,
} from "./templates.ts";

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
type DropReason = (typeof notificationDropReasons)[number];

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
  resent: (linkId: string) => `resent:${linkId}`,
  jobFailed: (jobId: string, actorId: string) => `job_failed:${jobId}:${actorId}`,
  /** By the invitation's audit entry, or by the Member the operator's new organization invited. */
  invited: (id: string) => `invited:${id}`,
  /** By the raise's audit entry and the administrator told (A). */
  ceilingRaised: (auditId: string, actorId: string) =>
    `checks_ceiling_raised:${auditId}:${actorId}`,
};

interface NoticeInput {
  kind: NoticeKind;
  key: string;
  /** The recipient. */
  actorId: string;
  projectId: string | null;
  caseId: string | null;
  assignmentId: string | null;
  sendAfter?: Date;
  detail?: Record<string, unknown>;
}

/**
 * Records notices and enqueues their sends, two statements however many; a notice whose key already
 * exists is left as it is. Answers the ids of the notices recorded.
 */
async function createNotices(
  tx: Tx,
  scope: Scope,
  inputs: readonly NoticeInput[],
): Promise<string[]> {
  if (inputs.length === 0) return [];
  const each = inputs.map((n) => ({ ...n, id: uuidv7(), sendAfter: n.sendAfter ?? scope.now }));
  const inserted = await rows<{ id: string; send_after: Date }>(
    tx,
    sql`INSERT INTO notifications (id, organization_id, project_id, case_id, assignment_id, actor_id, kind, key, send_after, detail, created_at, created_by_actor_id)
        SELECT n.id, ${scope.organizationId}::uuid, n."projectId", n."caseId", n."assignmentId", n."actorId", n.kind, n.key, n."sendAfter", coalesce(n.detail, '{}'), ${scope.now}, ${scope.actorId}::uuid
          FROM jsonb_to_recordset(${jsonb(each)}) AS n(id uuid, "projectId" uuid, "caseId" uuid, "assignmentId" uuid, "actorId" uuid, kind text, key text, "sendAfter" timestamptz, detail jsonb)
        ON CONFLICT (organization_id, key) DO NOTHING
        RETURNING id, send_after`,
  );
  const sendAfter = new Map(inserted.map((n) => [n.id, n.send_after]));
  await sendNotification.enqueueAll(
    tx,
    scope,
    inserted.map((n) => ({ notification_id: n.id })),
    { runAt: (p) => sendAfter.get(p.notification_id) },
  );
  return inserted.map((n) => n.id);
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
  via: "created" | "reassigned" | "escalated";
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
    /** Leaves out a recipient of one Assignment, for a repair that tells only people not yet told. */
    skipRecipient?: (assignmentId: string, actorId: string) => boolean;
    /** The notice key; `noticeKey.of` when absent. */
    keyOf?: (kind: NoticeKind, assignmentId: string, actorId: string) => string;
    /** When a Requirement's notices may go, where not at once: held while a Check may decide it (A). */
    sendAfterOf?: (requirementId: string) => Date | undefined;
  },
): Promise<number> {
  const notices = input.opened.flatMap((o) => {
    const requirement = input.after.requirements.find((r) => r.id === o.requirementId);
    const returned = input.returning?.requirementIds.includes(o.requirementId) === true;
    // A reassignment back to the pool asks its people as the pool does.
    const reassigned = o.via === "reassigned" && o.assigneeActorId !== null;
    const kind: NoticeKind = reassigned ? "reassigned" : returned ? "returned" : "assigned";
    const asked = input.before?.requirements.find((r) => r.id === o.requirementId)?.waitingOn;
    const sendAfter = input.sendAfterOf?.(o.requirementId);
    const detail =
      kind === "returned" && input.returning
        ? {
            by_actor_id: input.returning.byActorId,
            rationale: input.returning.rationale ?? null,
            from_requirement_id: input.returning.fromRequirementId,
          }
        : o.via === "escalated"
          ? { escalated: true }
          : undefined;
    const own = input.state.eligibility[o.requirementId] ?? [];
    return recipientsOf(o.assigneeActorId, requirement)
      .filter(
        (actorId) =>
          (o.via === "escalated") !== own.includes(actorId) &&
          actorId !== input.skipActorId &&
          !input.skipRecipient?.(o.id, actorId) &&
          !(o.via === "reassigned" && asked?.includes(actorId)),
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
 * on the first open Assignment that asks them (docs/api-surface.md, Notices).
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
  const own = new Set(loaded.state.eligibility[input.requirementId]);
  const notices = input.assignments.flatMap((a) =>
    recipientsOf(a.assignee_actor_id, requirement)
      .filter((actorId) => own.delete(actorId))
      .map((actorId) => ({
        kind: "overdue" as const,
        key: noticeKey.of("overdue", a.id, actorId),
        actorId,
        projectId: loaded.projectId,
        caseId: input.caseId,
        assignmentId: a.id,
      })),
  );
  return (await createNotices(ctx.tx, scopeOf(ctx), notices)).length;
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

interface NoticeRow {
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

const hostOf = (publicUrl: string) => new URL(publicUrl).host;

/** Text bound for a mail header, without the control characters that could end the header. */
const headerText = (text: string) => text.replace(/\p{Cc}/gu, "");

/** The case as the notice names it, its facts read as `recipient`, so it names only what they may read. */
async function noticeCase(tx: Tx, loaded: LoadedCase, recipient: string): Promise<NoticeCase> {
  const facts = await asActor(tx, recipient, (inner) => caseFacts(inner, loaded));
  return { ...(await readCaseHeading(tx, loaded.row.id)), facts };
}

/** Why an Assignment notice no longer applies at send time, or null when it still does. */
async function assignmentDrop(
  ctx: OperationContext,
  notice: NoticeRow,
): Promise<
  | { drop: DropReason }
  | {
      projectId: string;
      requirements: Evaluation["requirements"];
      content: Pick<AssignmentNotice, "case" | "requirement">;
    }
> {
  const assignment = await one<{
    status: string;
    assignee_actor_id: string | null;
    requirement_id: string;
    project_id: string;
    case_id: string;
    final_state: string | null;
  }>(
    ctx.tx,
    sql`SELECT a.status, a.assignee_actor_id, cr.requirement_id, a.project_id, a.case_id, c.final_state
          FROM assignments a
          JOIN case_requirements cr ON cr.id = a.case_requirement_id
          JOIN cases c ON c.id = a.case_id
         WHERE a.id = ${notice.assignment_id}`,
  );
  if (!assignment) return { drop: "closed" };
  if (assignment.final_state) return { drop: "case_ended" };
  if (assignment.status !== "open") return { drop: "closed" };
  const loaded = await loadCase(ctx, { caseId: assignment.case_id });
  const requirements = evaluate(loaded.state, ctx.now).requirements;
  const requirement = requirements.find((r) => r.id === assignment.requirement_id);
  const asked = recipientsOf(assignment.assignee_actor_id, requirement).includes(notice.actor_id);
  const mayComplete = await holds(
    ctx.tx,
    notice.actor_id,
    "project.assignments.complete",
    assignment.project_id,
  );
  if (!requirement || !asked || !mayComplete) return { drop: "not_eligible" };
  return {
    projectId: assignment.project_id,
    requirements,
    content: {
      case: await noticeCase(ctx.tx, loaded, notice.actor_id),
      requirement: {
        name: requirement.name,
        // A raised acknowledgement's addition recorded the failure as its reason (raise.ts).
        ...(requirement.id.startsWith(RAISED_REQUIREMENT_PREFIX) && requirement.changedBy?.reason
          ? { raised: requirement.changedBy.reason }
          : {}),
        ...(requirement.origin === "condition" ? { condition: requirement.whyRequired } : {}),
        // A deadline from a fact names its day, which falls due at the midnight after it.
        ...(requirement.dueAt
          ? { dueAt: parseDay(requirement.dueOn) ?? new Date(requirement.dueAt) }
          : {}),
        overdue: requirement.overdue,
      },
    },
  };
}

/** The display name of the Actor a notice's detail names, "Someone" for one the session cannot see. */
async function nameOf(tx: Tx, actorId: string): Promise<string> {
  const actor = await one<{ display_name: string }>(
    tx,
    sql`SELECT display_name FROM actors WHERE id = ${actorId}`,
  );
  return actor?.display_name ?? "Someone";
}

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
    fromName:
      requirements.find((r) => r.id === from)?.name ?? "a requirement no longer on the case",
    ...(typeof rationale === "string" && rationale ? { rationale } : {}),
  };
}

const aboutComment = (kind: NoticeKind): kind is CommentNotice["kind"] =>
  kind === "mentioned" || kind === "replied";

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
  const read = await one(
    ctx.tx,
    sql`SELECT 1 FROM case_reads WHERE case_id = ${comment.case_id} AND actor_id = ${notice.actor_id} AND read_through >= (SELECT created_at FROM notifications WHERE id = ${notice.id})`,
  );
  if (read) return { drop: "read" };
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
  const reads = await one(
    ctx.tx,
    sql`SELECT r.actor_id FROM ${caseReaders(comment.case_id)} WHERE r.actor_id = ${notice.actor_id}`,
  );
  if (!reads) return { drop: "not_eligible" };
  const { projectId, ...heading } = await readCaseHeading(ctx.tx, comment.case_id);
  const names = await actorNames(ctx.tx, mentioned);
  const project = await one<{ slug: string }>(
    ctx.tx,
    sql`SELECT slug FROM projects WHERE id = ${projectId}`,
  );
  return {
    content: {
      kind,
      case: heading,
      byName: await nameOf(ctx.tx, notice.detail.by_actor_id as string),
      quote: commentPlainText(comment.body, (id) => names[id] ?? "Someone"),
    },
    page: `/projects/${project?.slug}/cases/${comment.case_id}?tab=history#comment-${comment.id}`,
  };
}

/** The Organization's sign-in for the recipient, their address filled in, then `returnTo` if any. */
function signInLink(publicUrl: string, recipient: ActiveMember, returnTo?: string): string {
  const query = new URLSearchParams({
    organization: recipient.organization_slug,
    login_hint: recipient.email,
    ...(returnTo ? { return_to: returnTo } : {}),
  });
  return `${new URL(publicUrl).origin}/auth/sign-in?${query}`;
}

/** A raised ceiling's notice is dropped once its recipient no longer manages the Organization. */
const managerDrop = async (ctx: OperationContext, notice: NoticeRow) =>
  notice.kind === "checks_ceiling_raised" &&
  !(await holds(ctx.tx, notice.actor_id, "org.manage", null))
    ? { drop: "not_eligible" as const }
    : undefined;

/**
 * A notice to an Organization's Member about no Case, which opens through sign-in: an invitation,
 * from whoever sent it; or the raised check ceiling, opening the Organization's settings (A).
 */
async function organizationContent(
  ctx: OperationContext,
  notice: NoticeRow,
  recipient: ActiveMember,
  addressed: Addressed,
): Promise<InvitationNotice | CeilingNotice | undefined> {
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
 * Sends one notice. The row is locked and a notice already sent or dropped is left alone, so a
 * retried or repeated job sends once; an Assignment notice is re-checked and dropped when the
 * Case ended, the Assignment closed, or the recipient is no longer asked or permitted, a comment's
 * and a raised ceiling's likewise; an Assignment notice carries a fresh link. Every notice of a Case shares one thread.
 *
 * `Message-ID` is the notice's id and the attempt, never the notice's id alone: if the provider
 * accepts a message and the commit then fails, the link it carried rolls back with it, and the
 * retry mints another. A client that dedupes on `Message-ID` would otherwise show the first copy,
 * whose link answers not found; with a fresh id it shows the repeat, whose link works.
 */
export const sendNotification = defineJobKind({
  name: SEND_NOTIFICATION_JOB,
  payload: z.object({ notification_id: z.string() }),
  key: (p) => `notification:${p.notification_id}`,
  maxAttempts: 5,
  leaseSeconds: 60,
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  async handler(ctx, job) {
    const notice = await one<NoticeRow>(
      ctx.tx,
      sql`SELECT id, project_id, case_id, assignment_id, actor_id, kind, sent_at, dropped_at, detail
            FROM notifications WHERE id = ${job.payload.notification_id} FOR UPDATE`,
    );
    if (!notice || notice.sent_at || notice.dropped_at) return;
    const drop = async (reason: DropReason) => {
      await ctx.tx.execute(
        sql`UPDATE notifications SET dropped_at = ${ctx.now}, drop_reason = ${reason} WHERE id = ${notice.id}`,
      );
    };
    const checked = notice.assignment_id ? await assignmentDrop(ctx, notice) : undefined;
    if (checked && "drop" in checked) return drop(checked.drop);
    const commented = aboutComment(notice.kind)
      ? await commentContent(ctx, notice)
      : await managerDrop(ctx, notice);
    if (commented && "drop" in commented) return drop(commented.drop);
    const failedOn =
      notice.kind === "job_failed" && notice.case_id
        ? await noticeCase(ctx.tx, await loadCase(ctx, { caseId: notice.case_id }), notice.actor_id)
        : undefined;
    // An invited Member who signed in before the job ran is active and is still invited.
    const [recipient] = await membersIn(
      ctx.tx,
      [notice.actor_id],
      notice.kind === "invited" ? ["invited", "active"] : ["active"],
    );
    if (!recipient) return drop("no_email");
    const addressed = {
      recipientName: recipient.display_name,
      organizationName: recipient.organization,
    };
    let content: NoticeContent;
    const toOrganization = await organizationContent(ctx, notice, recipient, addressed);
    if (toOrganization) {
      content = toOrganization;
    } else if (commented) {
      // Through sign-in, since a comment is not an Assignment and carries no emailed link.
      content = {
        ...addressed,
        ...commented.content,
        link: { url: signInLink(ctx.publicUrl, recipient, commented.page) },
      };
    } else if (checked && notice.assignment_id && notice.kind !== "job_failed") {
      const link = await issueMagicLink(ctx.tx, scopeOf(ctx), {
        actorId: notice.actor_id,
        assignmentId: notice.assignment_id,
        projectId: checked.projectId,
        publicUrl: ctx.publicUrl,
        notificationId: notice.id,
      });
      const returned = await returnedContent(ctx, notice, checked.requirements);
      content = {
        // An Assignment's notice, as the database's check holds: no comment kind names one.
        kind: notice.kind as AssignmentNotice["kind"],
        ...addressed,
        ...checked.content,
        link: { url: link.url, expiresAt: link.expiresAt },
        ...(returned ? { returned } : {}),
        ...(notice.detail.escalated === true ? { escalated: true } : {}),
      };
    } else {
      content = {
        kind: "job_failed",
        ...addressed,
        ...(failedOn ? { case: failedOn } : {}),
        failure: {
          what: notice.detail.what as string,
          attempts: notice.detail.attempts as number,
        },
      };
    }
    const rendered = renderNotice(content);
    const host = hostOf(ctx.publicUrl);
    const thread = notice.case_id ? `<case-${notice.case_id}@${host}>` : undefined;
    const sent = await ctx.ports.email.send({
      to: [{ address: recipient.email, name: headerText(recipient.display_name) }],
      ...rendered,
      subject: headerText(rendered.subject),
      headers: {
        "Message-ID": `<${notice.id}.${job.attempts}@${host}>`,
        ...(thread ? { References: thread, "In-Reply-To": thread } : {}),
      },
    });
    await ctx.tx.execute(
      sql`UPDATE notifications SET sent_at = ${ctx.now}, provider_message_id = ${sent.providerMessageId} WHERE id = ${notice.id}`,
    );
  },
});
