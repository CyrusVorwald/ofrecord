import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import { formatDate } from "@ofrecord/engine";
import type { Requirement } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { proofHolds, requiresAccessCode } from "../cases/access-codes.ts";
import { loadRequirementSpec } from "../cases/catalog.ts";
import { requiresSignIn } from "../cases/sign-in.ts";
import { ServiceError } from "../errors.ts";
import { systemActorOf } from "../permissions.ts";
import type { ActingActor, OperationContext, ServiceDefaults } from "../registry/definition.ts";
import { type Scope, scopeOf } from "../scope.ts";
import { type BoundSession, one, rows, type Tx, withSession } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { hashSecret, newSecret } from "./secrets.ts";

/**
 * Emailed links (docs/security.md, magic links; DECISIONS.md, link lifetime): 32 random bytes in
 * the URL, only the SHA-256 hash stored, bound to one Actor and one Assignment, valid while the
 * Assignment is open and at most thirty days, used once by the decision it records. Reading the
 * page or adding a file from it never uses a link, so a mail scanner that follows it changes
 * nothing.
 */
const EMAIL_LINK_TTL_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Why a link did not open or did not record a decision. */
export type LinkRejection =
  | "expired"
  | "used"
  | "revoked"
  | "unknown"
  | "wrong_actor"
  | "sign_in_required"
  /** A participant's Requirement asks for an access code this browser has not entered (wave 7). */
  | "access_code_required";

/**
 * How long a link works, as its notice and its page say it (wave 7, ET-8): what the person can do
 * from it and until when, since reading it or adding a file never uses it up, only the act it is for.
 */
export const linkLife = (expiresAt: Date, act: LinkAct = "decide"): string =>
  `You can ${act === "send" ? "send this" : act === "acknowledge" ? "acknowledge this" : "decide"} from this link until ${formatDate(expiresAt)}.`;

/** What a link is for, as its life says it: a decision, a participant's sending, or an acknowledgement. */
export type LinkAct = "decide" | "send" | "acknowledge";

/** What each rejection tells the person, in plain words; the first four are a page's heading. */
export const linkRejectionMessages: Record<LinkRejection, string> = {
  expired: "This link has expired",
  used: "This link was already used",
  revoked: "This link no longer works",
  unknown: "This link is not valid",
  wrong_actor: "You are signed in as someone else. This link was sent to another person.",
  sign_in_required: "Sign in to decide.",
  access_code_required: "Enter your access code first.",
};

interface IssuedLink {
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
    /** Why a link no notice carries was minted. */
    reason?: string;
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
    affected: { actorId: input.actorId },
    detail: {
      assignment_id: input.assignmentId,
      recipient_actor_id: input.actorId,
      ...(input.notificationId ? { notification_id: input.notificationId } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
    },
  });
  return { id, secret, url: `${new URL(input.publicUrl).origin}/email/${secret}`, expiresAt };
}

/**
 * The secret of a link for an External Participant's open Assignment on a Requirement, minted by
 * the Organization's System, sent nowhere, and audited with the seed as its reason. It exists for
 * the demo seed, which acts as each participant through what their page calls while it holds their
 * notices until the end, and asks once per Requirement. Undefined where their notice would not go:
 * no open Assignment of theirs, a Member, a disabled participant, or links turned off (2).
 */
export async function linkForOpenAssignment(
  db: Db,
  now: Date,
  options: { publicUrl: string; defaults: Pick<ServiceDefaults, "external_participant_links"> },
  input: { organizationId: string; actorId: string; caseId: string; requirementId: string },
): Promise<string | undefined> {
  const { organizationId } = input;
  const system = await withSession(db, { organizationId }, (tx) =>
    systemActorOf(tx, organizationId),
  );
  if (!system) return undefined;
  return withSession(db, { organizationId, actorId: system.id }, async (tx) => {
    const links = options.defaults.external_participant_links;
    if ((await recipientOf(tx, input.actorId, links))?.kind !== "external_participant")
      return undefined;
    const open = await one<{ id: string; project_id: string }>(
      tx,
      sql`SELECT a.id, a.project_id FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
           WHERE a.case_id = ${input.caseId} AND cr.requirement_id = ${input.requirementId}
             AND a.assignee_actor_id = ${input.actorId} AND a.status = 'open'`,
    );
    if (!open) return undefined;
    const scope = { organizationId, actorId: system.id, now };
    const link = { actorId: input.actorId, assignmentId: open.id, projectId: open.project_id };
    const { publicUrl } = options;
    return (await issueMagicLink(tx, scope, { ...link, publicUrl, reason: "demo seed" })).secret;
  });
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

/**
 * Where a Member's link pointed once its ask closed (decided, withdrawn, or its case ended): the
 * case page at the requirement, which the link's own recipient, signed in, is sent to (wave 7,
 * D-17), and the address its sign-in returns to.
 */
export interface ClosedAsk {
  /** `/projects/<slug>/cases/<id>?requirement=<id>` */
  path: string;
  organizationSlug: string;
}

export type Resolved =
  | { ok: true; link: ResolvedLink }
  | {
      ok: false;
      reason: LinkRejection;
      organizationId?: string;
      linkId?: string;
      actorId?: string;
      /** For a Member's link whose ask is no longer open; never for a participant's (2). */
      closed?: ClosedAsk;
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
const linkColumns = sql`id, organization_id, actor_id, assignment_id, expires_at, used_at, revoked_at`;

/** The link stored under a secret's hash, read under a session bound to that hash. */
export function linkBySecret(db: Db, secret: string) {
  const magicLinkHash = hashSecret(secret);
  return withSession(db, { magicLinkHash }, (tx) =>
    one<LinkRow>(
      tx,
      sql`SELECT ${linkColumns} FROM magic_links WHERE token_hash = ${magicLinkHash}`,
    ),
  );
}

/** The Assignment a link is toward, with its Requirement's definition id. */
const assignmentTarget = (tx: Tx, assignmentId: string) =>
  one<{
    status: string;
    project_id: string;
    case_id: string;
    requirement_id: string;
    case_requirement_id: string;
  }>(
    tx,
    sql`SELECT a.status, a.project_id, a.case_id, cr.requirement_id, a.case_requirement_id
          FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
         WHERE a.id = ${assignmentId}`,
  );

/**
 * The session a link's page and commands run under (docs/tenancy-and-authorization.md, Actors), with
 * the kind of the Actor it names, read on the raw Organization setting before any session: the
 * link's own Member, or for an External Participant, who never holds a session of their own, the
 * owning Organization's System with the participant recorded as actor (2).
 */
export const linkSession = (db: Db, row: { organization_id: string; actor_id: string }) =>
  withSession(db, { organizationId: row.organization_id }, async (tx) => {
    const organizationId = row.organization_id;
    const actor = await one<{ kind: string }>(
      tx,
      sql`SELECT kind FROM actors WHERE id = ${row.actor_id}`,
    );
    if (actor?.kind !== "external_participant") {
      return { session: { organizationId, actorId: row.actor_id }, kind: actor?.kind };
    }
    const system = await systemActorOf(tx, organizationId);
    return system && { session: { organizationId, actorId: system.id }, kind: actor.kind };
  });

/** The recipient a link names, still here: an active Member, or an enabled participant where links are on. */
const recipientOf = (tx: Tx, actorId: string, links: boolean) =>
  one<{ kind: "member" | "external_participant"; email: string; display_name: string }>(
    tx,
    sql`SELECT a.kind, COALESCE(m.email, ep.email) AS email, a.display_name FROM actors a
          LEFT JOIN members m ON m.actor_id = a.id AND m.status = 'active'
          LEFT JOIN external_participants ep ON ep.actor_id = a.id
         WHERE a.id = ${actorId} AND a.disabled_at IS NULL
           AND (m.id IS NOT NULL OR (ep.id IS NOT NULL AND ${links}::boolean))`,
  );

/** The id of the same person's link for the same Assignment that a decision used, if there is one. */
async function usedSibling(
  db: Db,
  row: { organization_id: string; actor_id: string; assignment_id: string; id: string },
): Promise<string | undefined> {
  const session = (await linkSession(db, row))?.session;
  if (!session) return undefined;
  const found = await withSession(db, session, (tx) =>
    one<{ id: string }>(
      tx,
      sql`SELECT id FROM magic_links
           WHERE actor_id = ${row.actor_id} AND assignment_id = ${row.assignment_id}
             AND id <> ${row.id} AND used_at IS NOT NULL
           ORDER BY used_at DESC LIMIT 1`,
    ),
  );
  return found?.id;
}

/**
 * A Member's link whose Assignment is no longer open, read under the Member's own session, so a
 * removed Member, a lost grant, or a participant gets nothing: where the case is (`ClosedAsk`).
 */
async function closedAsk(
  db: Db,
  row: { organization_id: string; actor_id: string; assignment_id: string },
): Promise<{ closed?: ClosedAsk }> {
  const bound = await linkSession(db, row);
  if (bound?.kind !== "member") return {};
  const closed = await withSession(db, bound.session, async (tx) => {
    const recipient = await recipientOf(tx, row.actor_id, false);
    const target = await assignmentTarget(tx, row.assignment_id);
    if (recipient?.kind !== "member" || !target || target.status === "open") return;
    const at = await one<{ project: string; organization: string }>(
      tx,
      sql`SELECT p.slug AS project, o.slug AS organization FROM projects p
            JOIN organizations o ON o.id = p.organization_id WHERE p.id = ${target.project_id}`,
    );
    if (!at) return;
    const query = new URLSearchParams({ requirement: target.requirement_id });
    return {
      path: `/projects/${at.project}/cases/${target.case_id}?${query}`,
      organizationSlug: at.organization,
    };
  });
  return closed ? { closed } : {};
}

/**
 * The link a secret names, or why it does not open. The row is found by its hash alone before any
 * Actor is bound; the page then binds the link's session and checks the Member is active or the
 * participant enabled, the Actor enabled, and the Assignment visible and open. A participant's
 * link where `external_participant_links` is off no longer works (2). Reads only.
 */
export async function resolveMagicLink(
  db: Db,
  secret: string,
  now: Date,
  defaults: Pick<ServiceDefaults, "external_participant_links">,
): Promise<Resolved> {
  const row = await linkBySecret(db, secret);
  if (!row) return { ok: false, reason: "unknown" };
  const known = { organizationId: row.organization_id, linkId: row.id, actorId: row.actor_id };
  if (row.used_at) return { ok: false, reason: "used", ...known };
  if (row.revoked_at) {
    // A link a decision revoked says so: the person decided through another link of their own.
    const decidedBy = await usedSibling(db, row);
    return decidedBy
      ? { ok: false, reason: "used", ...known, linkId: decidedBy }
      : { ok: false, reason: "revoked", ...known, ...(await closedAsk(db, row)) };
  }
  if (row.expires_at.getTime() <= now.getTime()) {
    // An ask that closed is said as closed, expired or not: a new link would ask for nothing.
    const closed = await closedAsk(db, row);
    return closed.closed
      ? { ok: false, reason: "revoked", ...known, ...closed }
      : { ok: false, reason: "expired", ...known };
  }
  const session = (await linkSession(db, row))?.session;
  const found =
    session &&
    (await withSession(db, session, async (tx) => {
      const recipient = await recipientOf(tx, row.actor_id, defaults.external_participant_links);
      const organization = await one<{ slug: string; name: string }>(
        tx,
        sql`SELECT slug, name FROM organizations WHERE id = ${row.organization_id}`,
      );
      const target = await assignmentTarget(tx, row.assignment_id);
      return recipient && organization && target?.status === "open"
        ? { ...target, ...recipient, organization }
        : undefined;
    }));
  // A removed Member, a disabled participant or Actor, links turned off, a lost grant, or a closed
  // Assignment: the link no longer works; for the last, the page says where the case is.
  if (!session || !found)
    return { ok: false, reason: "revoked", ...known, ...(await closedAsk(db, row)) };
  return {
    ok: true,
    link: {
      id: row.id,
      session,
      actor: { id: row.actor_id, kind: found.kind, displayName: found.display_name },
      email: found.email,
      organization: { id: row.organization_id, ...found.organization },
      assignmentId: row.assignment_id,
      projectId: found.project_id,
      caseId: found.case_id,
      requirementId: found.requirement_id,
      expiresAt: row.expires_at,
    },
  };
}

/**
 * Stamps the first time a link's page opened, under the link's own session, so a link never opened
 * by its deadline is reported (notifications/delivery.ts). A mail scanner that follows the link
 * opens it too, so this says the page was fetched, not read: it can hide a failure, never invent one.
 */
export async function markLinkOpened(db: Db, link: ResolvedLink, now: Date): Promise<void> {
  await withSession(db, link.session, (tx) =>
    tx.execute(
      sql`UPDATE magic_links SET opened_at = ${now} WHERE id = ${link.id} AND opened_at IS NULL`,
    ),
  );
}

/**
 * What a refused link was being used for: its page fetched (`view`, which a mail scanner does
 * too) or a form on it posted (`post`, which only a person does). Audited with the refusal, so a
 * reviewer can tell a scanner's fetch from a person's attempt (quality api D-6).
 */
export type LinkUse = "view" | "post";

/**
 * Records a link that did not open in the audit log, before any Actor is bound, as a failed
 * sign-in is. Nothing is recorded for a link that names no Organization.
 */
export async function recordLinkRejection(
  db: Db,
  input: {
    organizationId: string;
    reason: LinkRejection;
    on: LinkUse;
    linkId?: string;
    actorId?: string;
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
        channel: "email",
        ...(input.linkId ? { subjectKind: "magic_link", subjectId: input.linkId } : {}),
        ...(input.actorId ? { affected: { actorId: input.actorId } } : {}),
        detail: {
          reason: input.reason,
          on: input.on,
          ...(input.actorId ? { recipient_actor_id: input.actorId } : {}),
        },
      },
    );
  });
}

/**
 * The error a decision through a rejected link answers with; the rejection is audited once it has
 * rolled back, under the session the post ran under, the System's for a participant (2). A link
 * already used answers a conflict, since the loser of two posts at once lands here; every other
 * reason is not permitted.
 */
function rejected(
  ctx: OperationContext,
  linkId: string,
  reason: Exclude<LinkRejection, "unknown">,
): ServiceError {
  const scope = scopeOf(ctx);
  const error = new ServiceError(
    reason === "used" ? "conflict" : "not_permitted",
    linkRejectionMessages[reason],
    { link_rejection: reason },
  );
  error.afterRollback = (runIn) =>
    runIn(ctx.session, async (tx) => {
      await audit(tx, scope, {
        kind: "magic_link.rejected",
        actorId: scope.actorId,
        channel: ctx.channel,
        subjectKind: "magic_link",
        subjectId: linkId,
        detail: { reason, on: "post" satisfies LinkUse },
      });
    });
  return error;
}

/** A link that passed every check under the Case lock, with the Requirement it is toward. */
interface CheckedLink {
  id: string;
  actorId: string;
  assignmentId: string;
  spec: Requirement | undefined;
  /** Whether the Requirement asked for an access code and the browser's proof opened it (wave 7). */
  codeChecked: boolean;
}

/** The link a post acts under and the Case and Requirement it names. */
type LinkTarget = Pick<ResolvedLink, "id" | "caseId" | "requirementId">;

/**
 * Checks the link inside the caller's transaction without using it: locks the Case and then the
 * link row, checks the link is unused, unrevoked, unexpired, the caller's own, held by an active
 * Member with an enabled Actor, and toward an open Assignment on this Case and Requirement, and
 * applies the sign-in rule. Adding a file from the emailed page checks the link this way and
 * leaves it usable for the decision.
 *
 * The Case is locked first because every other command locks the Case and then revokes links for
 * the Assignments it closed; taking the two locks in the same order everywhere means two requests
 * racing on one Assignment wait for each other instead of deadlocking. `loadCase` locking the same
 * Case again later in this transaction is a no-op.
 */
export async function checkMagicLink(
  ctx: OperationContext,
  link: LinkTarget,
  signedInAs: string | undefined,
  /** The proof of the access code this browser entered, for a Requirement that asks for one (wave 7). */
  accessCode?: string,
): Promise<CheckedLink> {
  const { tx } = ctx;
  const scope = scopeOf(ctx);
  await tx.execute(sql`SELECT 1 FROM cases WHERE id = ${link.caseId} FOR NO KEY UPDATE`);
  const row = await one<LinkRow>(
    tx,
    sql`SELECT ${linkColumns} FROM magic_links WHERE id = ${link.id} FOR UPDATE`,
  );
  const reject = (reason: Exclude<LinkRejection, "unknown">) => rejected(ctx, link.id, reason);
  if (!row || row.actor_id !== scope.actorId) throw reject("revoked");
  if (row.used_at) throw reject("used");
  if (row.revoked_at) throw reject("revoked");
  if (row.expires_at.getTime() <= scope.now.getTime()) throw reject("expired");
  // A removed Member's, disabled participant's, or disabled Actor's link stops working
  // (docs/security.md, magic links), and a participant's where links are off.
  const recipient = await recipientOf(tx, row.actor_id, ctx.defaults.external_participant_links);
  if (!recipient) throw reject("revoked");
  const target = await assignmentTarget(tx, row.assignment_id);
  if (
    target?.status !== "open" ||
    target.case_id !== link.caseId ||
    target.requirement_id !== link.requirementId
  ) {
    throw reject("revoked");
  }
  const spec = await loadRequirementSpec(tx, target.case_requirement_id);
  // A participant has no sign-in to require: the floor governs Members (2).
  if (recipient.kind === "member" && requiresSignIn(ctx.defaults, spec)) {
    if (signedInAs === undefined) throw reject("sign_in_required");
    if (signedInAs !== row.actor_id) throw reject("wrong_actor");
  }
  // A participant's access code, entered on this browser and still the current one (wave 7).
  const asked = await codeAsked(tx, recipient.kind, spec, link.caseId, row.actor_id, accessCode);
  if (asked === "refused") throw reject("access_code_required");
  return {
    id: row.id,
    actorId: row.actor_id,
    assignmentId: row.assignment_id,
    spec,
    codeChecked: asked === "checked",
  };
}

/**
 * Whether a participant's Requirement asks for an access code, and if so whether this browser's
 * proof opens the current one: `none` asked, `checked`, or `refused`.
 */
async function codeAsked(
  tx: Tx,
  kind: string,
  spec: Requirement | undefined,
  caseId: string,
  actorId: string,
  proof: string | undefined,
): Promise<"none" | "checked" | "refused"> {
  if (kind !== "external_participant" || !requiresAccessCode(spec)) return "none";
  return (await proofHolds(tx, { caseId, actorId }, proof)) ? "checked" : "refused";
}

/**
 * Uses the link inside the decision's transaction, before the command runs: every check of
 * `checkMagicLink`, then marks it used and revokes the same person's other links for the
 * Assignment. A refusal later in the transaction rolls all of this back, so a refused decision
 * leaves the link usable; a second use waits on the lock and answers a conflict.
 */
export async function consumeMagicLink(
  ctx: OperationContext,
  link: LinkTarget,
  signedInAs: string | undefined,
  accessCode?: string,
): Promise<void> {
  const { tx } = ctx;
  const scope = scopeOf(ctx);
  const row = await checkMagicLink(ctx, link, signedInAs, accessCode);
  // The decision is identified by the code only where it was asked for and checked here.
  if (ctx.magicLink?.accessCode && !row.codeChecked) {
    const { accessCode: _unchecked, ...rest } = ctx.magicLink;
    ctx.magicLink = rest;
  }
  await tx.execute(sql`UPDATE magic_links SET used_at = ${scope.now} WHERE id = ${row.id}`);
  await tx.execute(
    sql`UPDATE magic_links SET revoked_at = ${scope.now}
         WHERE actor_id = ${row.actorId} AND assignment_id = ${row.assignmentId} AND id <> ${row.id}
           AND used_at IS NULL AND revoked_at IS NULL AND ${revocable(scope.now)}`,
  );
  await audit(tx, scope, {
    kind: "magic_link.used",
    actorId: scope.actorId,
    channel: ctx.channel,
    subjectKind: "magic_link",
    subjectId: row.id,
    detail: { assignment_id: row.assignmentId, case_id: link.caseId },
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
