import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import type { Requirement } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { loadRequirementSpec, requiresSignIn } from "../cases/sign-in.ts";
import { ServiceError } from "../errors.ts";
import { activeMembers } from "../members.ts";
import { systemActorOf } from "../permissions.ts";
import type { ActingActor, ServiceDefaults } from "../registry/definition.ts";
import type { Scope } from "../scope.ts";
import { type BoundSession, one, rows, type Tx, withSession } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { hashSecret, newSecret } from "./secrets.ts";

/**
 * Emailed links (docs/security.md, magic links; DECISIONS.md, link lifetime): 32 random bytes in
 * the URL, only the SHA-256 hash stored, bound to one Actor and one Assignment, valid while the
 * Assignment is open and at most thirty days, used once by the decision it records. Reading the
 * page or attaching a file from it never uses a link, so a mail scanner that follows it changes
 * nothing.
 */
export const EMAIL_LINK_TTL_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Why a link did not open or did not record a decision. */
export type LinkRejection =
  | "expired"
  | "used"
  | "revoked"
  | "unknown"
  | "wrong_actor"
  | "sign_in_required";

/** What each rejection tells the person, in plain words; the first four are a page's heading. */
export const linkRejectionMessages: Record<LinkRejection, string> = {
  expired: "This link has expired",
  used: "This link was already used",
  revoked: "This link no longer works",
  unknown: "This link is not valid",
  wrong_actor: "You are signed in as someone else. This request was sent to another person.",
  sign_in_required: "Sign in to record this decision.",
};

export interface IssuedLink {
  id: string;
  /** The secret in the URL, shown once; only its hash is stored. */
  secret: string;
  url: string;
  expiresAt: Date;
}

/**
 * Mints a link for one Actor and one Assignment in the caller's transaction and audits the issue.
 * `projectId` is the Assignment's Project, which the link row carries for its visibility.
 */
export async function issueMagicLink(
  tx: Tx,
  scope: Scope,
  input: {
    actorId: string;
    assignmentId: string;
    projectId: string;
    publicUrl: string;
    notificationId?: string;
  },
): Promise<IssuedLink> {
  const id = uuidv7();
  const secret = newSecret();
  const expiresAt = new Date(scope.now.getTime() + EMAIL_LINK_TTL_DAYS * DAY_MS);
  await tx.execute(
    sql`INSERT INTO magic_links (id, organization_id, project_id, token_hash, actor_id, assignment_id, expires_at, created_by_actor_id)
        VALUES (${id}, ${scope.organizationId}, ${input.projectId}, ${hashSecret(secret)}, ${input.actorId}, ${input.assignmentId}, ${expiresAt}, ${scope.actorId})`,
  );
  await audit(tx, scope, {
    kind: "magic_link.issued",
    actorId: scope.actorId,
    channel: "email",
    subjectKind: "magic_link",
    subjectId: id,
    detail: {
      assignment_id: input.assignmentId,
      recipient_actor_id: input.actorId,
      ...(input.notificationId ? { notification_id: input.notificationId } : {}),
    },
  });
  return { id, secret, url: `${new URL(input.publicUrl).origin}/email/${secret}`, expiresAt };
}

/** A link that opens: its bound session and everything the page and the decision need. */
export interface ResolvedLink {
  id: string;
  session: BoundSession;
  actor: ActingActor;
  /** The recipient's address, for the sign-in hint. */
  email: string;
  organization: { id: string; slug: string; name: string };
  assignmentId: string;
  projectId: string;
  caseId: string;
  /** The definition id of the Requirement the Assignment is toward. */
  requirementId: string;
  expiresAt: Date;
}

export type Resolved =
  | { ok: true; link: ResolvedLink }
  | {
      ok: false;
      reason: LinkRejection;
      organizationId?: string;
      linkId?: string;
      actorId?: string;
      /** For a used link: its Assignment and when it was used, so its page can say what was decided. */
      used?: { assignmentId: string; at: Date };
    };

interface LinkRow {
  id: string;
  organization_id: string;
  actor_id: string;
  assignment_id: string;
  expires_at: Date;
  used_at: Date | null;
  revoked_at: Date | null;
}

/** The link stored under a secret's hash, read under a session bound to that hash. */
export const linkByHash = (tx: Tx, magicLinkHash: string) =>
  one<LinkRow>(
    tx,
    sql`SELECT id, organization_id, actor_id, assignment_id, expires_at, used_at, revoked_at FROM magic_links WHERE token_hash = ${magicLinkHash}`,
  );

const findByHash = (db: Db, secret: string) => {
  const magicLinkHash = hashSecret(secret);
  return withSession(db, { magicLinkHash }, (tx) => linkByHash(tx, magicLinkHash));
};

/**
 * The link a secret names, or why it does not open. The row is found by its hash alone before any
 * Actor is bound; the page then binds the link's Actor and checks the Member is active, the Actor
 * enabled, and the Assignment visible and open. Reads only.
 */
export async function resolveMagicLink(db: Db, secret: string, now: Date): Promise<Resolved> {
  const row = await findByHash(db, secret);
  if (!row) return { ok: false, reason: "unknown" };
  const known = { organizationId: row.organization_id, linkId: row.id, actorId: row.actor_id };
  if (row.used_at) {
    return {
      ok: false,
      reason: "used",
      ...known,
      used: { assignmentId: row.assignment_id, at: row.used_at },
    };
  }
  if (row.revoked_at) return { ok: false, reason: "revoked", ...known };
  if (row.expires_at.getTime() <= now.getTime()) return { ok: false, reason: "expired", ...known };
  const session: BoundSession = { organizationId: row.organization_id, actorId: row.actor_id };
  const found = await withSession(db, session, async (tx) => {
    const [member] = await activeMembers(tx, [row.actor_id]);
    if (!member) return undefined;
    const target = await one<{
      slug: string;
      project_id: string;
      case_id: string;
      requirement_id: string;
    }>(
      tx,
      sql`SELECT o.slug, a.project_id, a.case_id, cr.requirement_id
            FROM assignments a
            JOIN case_requirements cr ON cr.id = a.case_requirement_id
            JOIN organizations o ON o.id = a.organization_id
           WHERE a.id = ${row.assignment_id} AND a.status = 'open'`,
    );
    return target ? { ...target, ...member } : undefined;
  });
  // A removed Member, a disabled Actor, a lost grant, or a closed Assignment: the link no longer works.
  if (!found) return { ok: false, reason: "revoked", ...known };
  return {
    ok: true,
    link: {
      id: row.id,
      session,
      actor: { id: row.actor_id, kind: "member", displayName: found.display_name },
      email: found.email,
      organization: { id: row.organization_id, slug: found.slug, name: found.organization },
      assignmentId: row.assignment_id,
      projectId: found.project_id,
      caseId: found.case_id,
      requirementId: found.requirement_id,
      expiresAt: row.expires_at,
    },
  };
}

/**
 * Records a link that did not open in the audit log, before any Actor is bound, as a failed
 * sign-in is. Nothing is recorded for a link that names no Organization.
 */
export async function recordLinkRejection(
  db: Db,
  input: {
    organizationId: string;
    reason: LinkRejection;
    linkId?: string;
    actorId?: string;
    channel?: string;
    now: Date;
  },
): Promise<void> {
  await withSession(db, { organizationId: input.organizationId }, async (tx) => {
    const system = await systemActorOf(tx, input.organizationId);
    if (!system) return;
    await audit(
      tx,
      { organizationId: input.organizationId, actorId: system.id, now: input.now },
      {
        kind: "magic_link.rejected",
        actorId: null,
        channel: input.channel ?? "email",
        ...(input.linkId ? { subjectKind: "magic_link", subjectId: input.linkId } : {}),
        detail: {
          reason: input.reason,
          ...(input.actorId ? { recipient_actor_id: input.actorId } : {}),
        },
      },
    );
  });
}

/**
 * The error a decision through a rejected link answers with; the rejection is audited once it has
 * rolled back. A link already used answers a conflict, since the loser of two posts at once lands
 * here; every other reason is not permitted.
 */
function rejected(
  scope: Scope,
  channel: string,
  linkId: string,
  reason: Exclude<LinkRejection, "unknown">,
): ServiceError {
  const error = new ServiceError(
    reason === "used" ? "conflict" : "not_permitted",
    linkRejectionMessages[reason],
    { link_rejection: reason },
  );
  error.afterRollback = (runIn) =>
    runIn({ organizationId: scope.organizationId, actorId: scope.actorId }, async (tx) => {
      await audit(tx, scope, {
        kind: "magic_link.rejected",
        actorId: scope.actorId,
        channel,
        subjectKind: "magic_link",
        subjectId: linkId,
        detail: { reason },
      });
    });
  return error;
}

/** A link that passed every check under the Case lock, with the Requirement it is toward. */
export interface CheckedLink {
  id: string;
  actorId: string;
  assignmentId: string;
  caseRequirementId: string;
  spec: Requirement | undefined;
}

/**
 * Checks the link inside the caller's transaction without using it: locks the Case and then the
 * link row, checks the link is unused, unrevoked, unexpired, the caller's own, held by an active
 * Member with an enabled Actor, and toward an open Assignment on this Case and Requirement, and
 * applies the sign-in rule. Attaching a file from the emailed page checks the link this way and
 * leaves it usable for the decision.
 *
 * The Case is locked first because every other command locks the Case and then revokes links for
 * the Assignments it closed; taking the two locks in the same order everywhere means two requests
 * racing on one Assignment wait for each other instead of deadlocking. `loadCase` locking the same
 * Case again later in this transaction is a no-op.
 */
export async function checkMagicLink(
  tx: Tx,
  scope: Scope,
  input: {
    linkId: string;
    signedInAs: string | undefined;
    caseId: string;
    requirementId: string;
    defaults: ServiceDefaults;
    channel: string;
  },
): Promise<CheckedLink> {
  await tx.execute(sql`SELECT 1 FROM cases WHERE id = ${input.caseId} FOR UPDATE`);
  const row = await one<LinkRow>(
    tx,
    sql`SELECT id, organization_id, actor_id, assignment_id, expires_at, used_at, revoked_at FROM magic_links WHERE id = ${input.linkId} FOR UPDATE`,
  );
  const reject = (reason: Exclude<LinkRejection, "unknown">) =>
    rejected(scope, input.channel, input.linkId, reason);
  if (!row || row.actor_id !== scope.actorId) throw reject("revoked");
  if (row.used_at) throw reject("used");
  if (row.revoked_at) throw reject("revoked");
  if (row.expires_at.getTime() <= scope.now.getTime()) throw reject("expired");
  // A removed Member's or disabled Actor's link stops working (docs/security.md, magic links).
  if ((await activeMembers(tx, [row.actor_id])).length === 0) throw reject("revoked");
  const target = await one<{
    status: string;
    case_id: string;
    requirement_id: string;
    case_requirement_id: string;
  }>(
    tx,
    sql`SELECT a.status, a.case_id, cr.requirement_id, a.case_requirement_id
          FROM assignments a
          JOIN case_requirements cr ON cr.id = a.case_requirement_id
         WHERE a.id = ${row.assignment_id}`,
  );
  if (
    target?.status !== "open" ||
    target.case_id !== input.caseId ||
    target.requirement_id !== input.requirementId
  ) {
    throw reject("revoked");
  }
  const spec = await loadRequirementSpec(tx, target.case_requirement_id);
  if (requiresSignIn(input.defaults, spec)) {
    if (input.signedInAs === undefined) throw reject("sign_in_required");
    if (input.signedInAs !== row.actor_id) throw reject("wrong_actor");
  }
  return {
    id: row.id,
    actorId: row.actor_id,
    assignmentId: row.assignment_id,
    caseRequirementId: target.case_requirement_id,
    spec,
  };
}

/**
 * Uses the link inside the decision's transaction, before the command runs: every check of
 * `checkMagicLink`, then marks it used and revokes the same person's other links for the
 * Assignment. A refusal later in the transaction rolls all of this back, so a refused decision
 * leaves the link usable; a second use waits on the lock and answers a conflict.
 */
export async function consumeMagicLink(
  tx: Tx,
  scope: Scope,
  input: Parameters<typeof checkMagicLink>[2],
): Promise<void> {
  const row = await checkMagicLink(tx, scope, input);
  await tx.execute(sql`UPDATE magic_links SET used_at = ${scope.now} WHERE id = ${row.id}`);
  await tx.execute(
    sql`UPDATE magic_links SET revoked_at = ${scope.now}
         WHERE actor_id = ${row.actorId} AND assignment_id = ${row.assignmentId} AND id <> ${row.id}
           AND used_at IS NULL AND revoked_at IS NULL AND ${revocable(scope.now)}`,
  );
  await audit(tx, scope, {
    kind: "magic_link.used",
    actorId: scope.actorId,
    channel: input.channel,
    subjectKind: "magic_link",
    subjectId: row.id,
    detail: { assignment_id: row.assignmentId, case_id: input.caseId },
  });
}

/**
 * A revoke touches only links less than a day past their expiry, so it leaves alone the rows the
 * maintenance purge deletes and the two never wait on each other for the same rows (an expired
 * link does not open anyway). Expiry here is judged by the service's clock, as opening a link
 * judges it; the purge reads the database's, and the two agree but for clock drift.
 */
const revocable = (now: Date) => sql`expires_at >= ${now}::timestamptz - interval '1 day'`;

/** Links toward Assignments that closed or were reassigned away stop working at once. */
export async function revokeLinksForAssignments(
  tx: Tx,
  now: Date,
  assignmentIds: readonly string[],
): Promise<number> {
  if (assignmentIds.length === 0) return 0;
  const revoked = await rows<{ id: string }>(
    tx,
    sql`UPDATE magic_links SET revoked_at = ${now}
         WHERE assignment_id = ANY(${uuidArray(assignmentIds)}) AND used_at IS NULL AND revoked_at IS NULL
           AND ${revocable(now)}
         RETURNING id`,
  );
  return revoked.length;
}

/**
 * Links past their expiry by a day, used or not, are removed by the worker's maintenance. The
 * predicate reads the database clock, not the service's: the policies that let the worker see and
 * delete an expired link compare with the database's `now()`, and one clock on both sides means
 * the purge never asks for a row the policy hides.
 */
export async function purgeExpiredMagicLinks(tx: Tx): Promise<number> {
  const deleted = await tx.execute(
    sql`DELETE FROM magic_links WHERE expires_at < now() - interval '1 day'`,
  );
  return deleted.rowCount ?? 0;
}
