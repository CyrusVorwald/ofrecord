import { refusals, removeConfirmation } from "@ofrecord/engine";
import type { Issue, MemberRow, ProjectRow, RoleGrantRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { organizationOnlyText } from "@ofrecord/schemas/permission-text";
import { UNDO_HOLD_MS } from "@ofrecord/schemas/undo";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { type AuditEntry, type AuditKind, audit } from "../audit/log.ts";
import { waitingOn } from "../cases/eligibility.ts";
import { revokeIdentitiesOf } from "../chat/identities.ts";
import { endConnectionsOf } from "../connections/grants.ts";
import {
  databaseCode,
  invalidFields,
  notFound,
  notPermitted,
  refused,
  refusedByDatabase,
  ServiceError,
} from "../errors.ts";
import { createNotice, noticeKey } from "../notifications/index.ts";
import { idPage } from "../pagination.ts";
import { refuseInvited } from "../participants.ts";
import {
  asActor,
  asSystem,
  type EffectivePermissions,
  effectivePermissions,
  holdersOf,
  systemActorOf,
} from "../permissions.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one, rows, type Tx } from "../session/index.ts";
import { lockTx, uuidArray } from "../sql.ts";
import { turnOffWebhooksOf } from "../webhooks/owners.ts";
import {
  addGrants,
  insertMemberRows,
  insertProject,
  nameFromEmail,
  placeholder,
  reprojectForGrants,
} from "./writes.ts";

/** A member's sign-ins, newest or oldest first by `order` (`audit_events_sign_ins_idx`). */
const signIn = (order: "min" | "max") =>
  sql`(SELECT ${sql.raw(order)}(e.occurred_at) FROM audit_events e
        WHERE e.kind = 'sign_in.succeeded' AND e.actor_id = m.actor_id)`;

/**
 * A Member as `MemberRow` has them at `now`: when they joined (their first sign-in, else when an
 * active member was made), when they were last seen (their sessions' activity or their last
 * sign-in), and while a delegation of theirs is in force, when the last ends (wave 7, SA-2, SA-6).
 */
export const memberColumns = (
  now: Date,
) => sql`m.id, m.actor_id, m.email, a.display_name, m.status, m.created_at,
  (SELECT s.state FROM email_addresses s WHERE s.address = lower(m.email) AND s.cleared_at IS NULL) AS email_state,
  CASE WHEN m.status = 'invited' THEN NULL ELSE COALESCE(${signIn("min")}, m.created_at) END AS joined_at,
  GREATEST(${signIn("max")}, (SELECT max(s.last_seen_at) FROM sessions s WHERE s.actor_id = m.actor_id)) AS last_seen_at,
  (SELECT max(d.ends_at) FROM delegations d WHERE d.from_actor_id = m.actor_id AND d.revoked_at IS NULL
      AND d.starts_at <= ${now} AND d.ends_at > ${now}) AS away_until,
  (SELECT d.time_zone FROM delegations d WHERE d.from_actor_id = m.actor_id AND d.revoked_at IS NULL
      AND d.starts_at <= ${now} AND d.ends_at > ${now} ORDER BY d.ends_at DESC, d.id LIMIT 1) AS away_time_zone,
  COALESCE((SELECT max(e.occurred_at) FROM audit_events e WHERE e.kind = 'member.invited' AND e.subject_id = m.id),
      CASE WHEN m.status = 'invited' THEN m.created_at END) AS invited_at`;
const grantColumns = sql`id, member_id, role_id, project_id, created_at, revoked_at`;
export const projectColumns = sql`id, name, slug, archived_at, created_at, updated_at`;

const memberRow = async (ctx: OperationContext, id: string) =>
  seenBy(
    ctx,
    await exactlyOne<z.input<typeof MemberRow>>(
      ctx.tx,
      sql`SELECT ${memberColumns(ctx.now)} FROM members m JOIN actors a ON a.id = m.actor_id WHERE m.id = ${id}`,
      "member",
    ),
  );

/**
 * Whether the caller may read when others were last seen: who manages members across the
 * Organization, as who may export them (wave 7, SA-2). A project's administrator reads when each
 * joined, never when they were last signed in.
 */
const readsLastSeen = (ctx: OperationContext) =>
  ctx.permissions.organization.has("org.members.manage");

/** A member row as the caller may read it: when they were last seen only to who manages members. */
export const seenBy = <R extends { last_seen_at?: unknown }>(ctx: OperationContext, row: R): R =>
  readsLastSeen(ctx) ? row : { ...row, last_seen_at: null };
type Rows = { projects: z.input<typeof ProjectRow>; role_grants: z.input<typeof RoleGrantRow> };
const rowOf = <K extends keyof Rows>(tx: Tx, table: K, id: string) =>
  exactlyOne<Rows[K]>(
    tx,
    sql`SELECT ${table === "projects" ? projectColumns : grantColumns} FROM ${sql.identifier(table)} WHERE id = ${id}`,
    table,
  );

type AdministrationSubject = "member" | "role_grant" | "role" | "project" | "organization";

/**
 * What an administration event says, so a reader checks again only what it changes for them
 * (apps/web/src/lib/sync.ts), as Linear tells a client of its own sync groups alone: a Member's
 * change names the Member's Actor, a grant's names its Member's Actor and Project, both at the
 * Organization level, so the Member hears of it even once the change hides the Project from them; a
 * Project's is the Project's own, read by whoever sees it, and says `archived` when it was archived
 * or restored; a Role's names nothing beyond the Role, read by every Member of its Organization,
 * since the session names permissions, not Roles, so each reads their session again; the
 * Organization's names nothing.
 */
async function eventOf(
  tx: Tx,
  subjectKind: AdministrationSubject,
  subjectId: string,
  detail: Record<string, unknown>,
): Promise<{ projectId: string | null; payload: Record<string, unknown> }> {
  if (subjectKind === "project") {
    const payload = "archived" in detail ? { archived: detail.archived } : {};
    return { projectId: subjectId, payload };
  }
  if (subjectKind === "organization" || subjectKind === "role")
    return { projectId: null, payload: {} };
  const memberId = subjectKind === "member" ? subjectId : String(detail.member_id);
  const member = await exactlyOne<{ actor_id: string }>(
    tx,
    sql`SELECT actor_id FROM members WHERE id = ${memberId}`,
    "member",
  );
  const payload =
    subjectKind === "member"
      ? { actor_id: member.actor_id }
      : { actor_id: member.actor_id, project_id: detail.project_id ?? null };
  return { projectId: null, payload };
}

/**
 * The audit entry of an administration write (docs/security.md, Application audit log), and its
 * event (`eventOf`), which the settings and the reader it names read again.
 */
export async function record(
  ctx: OperationContext,
  kind: AuditKind,
  subjectKind: AdministrationSubject,
  subjectId: string,
  detail: Record<string, unknown>,
  affected?: AuditEntry["affected"],
) {
  const scope = scopeOf(ctx);
  const entry = await audit(ctx.tx, scope, {
    kind,
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind,
    subjectId,
    detail,
    ...(affected ? { affected } : {}),
  });
  const event = await eventOf(ctx.tx, subjectKind, subjectId, detail);
  ctx.emit([{ type: `${subjectKind}.changed`, subjectId, ...event }]);
  return entry;
}

const MANAGE_MEMBERS = "org.members.manage";

function requireAdministration(ctx: OperationContext, grants: { projectId: string | null }[]) {
  if (ctx.permissions.holds(MANAGE_MEMBERS, null)) return;
  for (const g of grants) {
    if (g.projectId === null) throw notPermitted();
    ctx.require("project.manage", g.projectId);
  }
}

/**
 * The grants a write asks for, checked: each Role and Project exists, a Role with an organization
 * permission is granted across the Organization only, and the caller administers every grant.
 */
async function checkedGrants(
  ctx: OperationContext,
  grants: { role_id: string; project_id: string | null }[],
  pathOf: (index: number) => Issue["path"],
): Promise<{ roleId: string; projectId: string | null }[]> {
  const roles = new Map(
    (
      await rows<{ id: string; name: string; permissions: string[] }>(
        ctx.tx,
        sql`SELECT id, name, permissions FROM roles WHERE id = ANY(${uuidArray(grants.map((g) => g.role_id))})`,
      )
    ).map((r) => [r.id, r]),
  );
  const named = grants.flatMap((g) => (g.project_id ? [g.project_id] : []));
  const projects = new Set(
    (
      await rows<{ id: string }>(
        ctx.tx,
        sql`SELECT id FROM projects WHERE id = ANY(${uuidArray(named)})`,
      )
    ).map((p) => p.id),
  );
  const issues: Issue[] = [];
  const checked = grants.map((g, i) => {
    const role = roles.get(g.role_id);
    if (!role) throw notFound("That role was not found.");
    if (g.project_id !== null && !projects.has(g.project_id))
      throw notFound("That project was not found.");
    if (g.project_id !== null && role.permissions.some((p) => p.startsWith("org.")))
      issues.push({ path: pathOf(i), message: organizationOnlyText(role.name) });
    return { roleId: g.role_id, projectId: g.project_id };
  });
  requireAdministration(ctx, checked);
  if (issues.length) throw invalidFields(issues);
  return checked;
}

/**
 * What a member who lost the right to administer a grant meanwhile is told, by another
 * administrator's change made while they waited (review R3-6: only the true reason).
 */
const NO_LONGER_ADMINISTERS = "You no longer administer this role.";
/** What a member who lost the right to manage the organization meanwhile is told (review R4-1, R4-2). */
export const NO_LONGER_MANAGES_ORG = "You no longer manage the organization.";
/** What a member who lost the right to manage members meanwhile is told. */
const NO_LONGER_MANAGES = "You no longer manage members.";
/** What a change that would leave no one to manage members is told, the database's refusal too. */
const LAST_ADMINISTRATOR = "This would leave no active member who can manage members.";

/**
 * Takes the Organization's administrators' lock, then, for the grants a write changes, reads again
 * whether the caller still administers them (review R2-4): another administrator may have changed
 * the caller's own grant while this one waited for the lock.
 */
async function lockAdministrators(
  ctx: OperationContext,
  grants: readonly { projectId: string | null }[],
  message = NO_LONGER_ADMINISTERS,
) {
  await lockAndRecheck(
    ctx,
    (now) =>
      now.organization.has(MANAGE_MEMBERS) ||
      grants.every((g) => g.projectId !== null && now.project(g.projectId).has("project.manage")),
    message,
  );
}

/**
 * Takes the Organization's administrators' lock, then reads the caller's permissions again and
 * refuses unless `holds` them still (reviews R2-4, R4-1): a demotion committed while the write
 * waited is seen. The Organization's own System Actor holds every permission by no grant anyone
 * could change, so it is not read again; known by its id, never by a context's kind (R4-3).
 */
export async function lockAndRecheck(
  ctx: OperationContext,
  holds: (now: EffectivePermissions) => boolean,
  message: string,
): Promise<void> {
  await lockTx(ctx.tx, "administrators", ctx.session.organizationId);
  if ((await systemActorOf(ctx.tx, ctx.session.organizationId))?.id === ctx.actor.id) return;
  if (!holds(await effectivePermissions(ctx.tx, ctx.actor.id))) throw notPermitted(message);
}

/**
 * The database's refusal of a write the caller may no longer make (its insert and update rules
 * and `guard_member_update`, reviews N11 and R2-5) said as the service says it, never as a
 * failed query (R2-4, R3-2).
 */
export async function permittedOrRefused<T>(change: Promise<T>, message: string): Promise<T> {
  try {
    return await change;
  } catch (error) {
    if (refusedByDatabase(error)) throw notPermitted(message);
    throw error;
  }
}

/**
 * Grants as `addGrants` does, the database's refusal of a grant the caller may no longer make
 * (its insert rule, review N11) said as the service says it, never as a failed query (R2-4).
 */
const grantedOrRefused = (...args: Parameters<typeof addGrants>) =>
  permittedOrRefused(addGrants(...args), NO_LONGER_ADMINISTERS);

/**
 * The database's own refusal of a change that leaves no active member who manages members (its
 * `keep_an_administrator` trigger, review R2-5), said as the service says it.
 */
async function keepingAnAdministrator<T>(
  change: Promise<T>,
  message = NO_LONGER_ADMINISTERS,
): Promise<T> {
  try {
    return await permittedOrRefused(change, message);
  } catch (error) {
    const said = (error as { cause?: { message?: string } })?.cause?.message ?? String(error);
    if (databaseCode(error) === "23514" && /manage members/.test(said))
      throw refused({ code: "last-administrator", message: LAST_ADMINISTRATOR });
    throw error;
  }
}

/** Refuses unless an active Member still holds `org.members.manage` across the Organization. */
async function requireAnAdministrator(tx: Tx): Promise<void> {
  if ((await holdersOf(tx, MANAGE_MEMBERS)).length === 0) {
    throw refused({
      code: "last-administrator",
      message: LAST_ADMINISTRATOR,
    });
  }
}

async function setArchived(ctx: OperationContext, projectId: string, archived: boolean) {
  const changed = await one(
    ctx.tx,
    sql`UPDATE projects SET archived_at = ${archived ? ctx.now : null}
         WHERE id = ${projectId} AND (archived_at IS NULL) = ${archived} RETURNING id`,
  );
  if (changed) await record(ctx, "project.updated", "project", projectId, { archived });
  return rowOf(ctx.tx, "projects", projectId);
}

const createProject = implement(contracts.createProject, {
  scope: "organization",
  async handler(ctx, input) {
    const id = await insertProject(ctx.tx, scopeOf(ctx), input);
    const project = await rowOf(ctx.tx, "projects", id);
    await record(ctx, "project.created", "project", id, { name: project.name, slug: project.slug });
    return project;
  },
});

const updateProject = implement(contracts.updateProject, {
  scope: "project",
  async handler(ctx, input) {
    const changed = await one(
      ctx.tx,
      sql`UPDATE projects SET name = ${input.name}
           WHERE id = ${input.project_id} AND name IS DISTINCT FROM ${input.name} RETURNING id`,
    );
    if (changed)
      await record(ctx, "project.updated", "project", input.project_id, { name: input.name });
    return rowOf(ctx.tx, "projects", input.project_id);
  },
});

const archiveProject = implement(contracts.archiveProject, {
  scope: "project",
  // Held FOR UPDATE by the permission check itself, which `start-case`'s KEY SHARE waits on, so no
  // case starts while the open ones are counted, and two archives queue rather than deadlock.
  projectLock: "update",
  async handler(ctx, input) {
    const project = await exactlyOne<{ name: string }>(
      ctx.tx,
      sql`SELECT name FROM projects WHERE id = ${input.project_id}`,
      "project",
    );
    const { open } = await asSystem(ctx.tx, ctx.session, (tx) =>
      exactlyOne<{ open: number }>(
        tx,
        sql`SELECT count(*)::int AS open FROM cases WHERE project_id = ${input.project_id} AND final_state IS NULL`,
        "count",
      ),
    );
    if (open > 0) throw refused(refusals.projectHasOpenCases(project.name, open));
    return setArchived(ctx, input.project_id, true);
  },
});

const restoreProject = implement(contracts.restoreProject, {
  scope: "project",
  handler: (ctx, input) => setArchived(ctx, input.project_id, false),
});

/** What an address is now, read before it is invited: none, or a Member and their standing. */
type Existing = { id: string; status: string; display_name: string } | undefined;

const existingMember = (ctx: OperationContext, email: string) =>
  one<{ id: string; status: string; display_name: string }>(
    ctx.tx,
    sql`SELECT m.id, m.status, a.display_name FROM members m JOIN actors a ON a.id = m.actor_id
         WHERE lower(m.email) = ${email.toLowerCase()}`,
  );

/**
 * Why an address may not be invited, in the sentence the person reads, or nothing: an outside
 * participant's address, an active member's, or a removed member's for a caller who may not bring
 * them back. Read under the locks `lockInvitations` takes.
 */
async function invitationProblem(
  ctx: OperationContext,
  email: string,
  existing: Existing,
): Promise<string | undefined> {
  try {
    // An address invited for a Party cannot be a Member's too (2).
    await refuseInvited(ctx.tx, email.toLowerCase());
  } catch (error) {
    if (error instanceof ServiceError) return error.message;
    throw error;
  }
  if (existing?.status === "active")
    return `${existing.display_name} is already a member. Grant them a role instead.`;
  if (existing?.status === "removed" && !ctx.permissions.organization.has(MANAGE_MEMBERS))
    return "Bringing back a removed member takes managing members.";
  return undefined;
}

/**
 * The locks every invitation takes, so two never both find an address free, then whether the caller
 * still administers the grants asked for (review R3-2).
 */
async function lockInvitations(
  ctx: OperationContext,
  grants: readonly { projectId: string | null }[],
) {
  await lockAdministrators(ctx, grants);
  await lockTx(ctx.tx, "participants", ctx.session.organizationId);
}

/**
 * Invites one address already checked by `invitationProblem`: a new Member, or one still invited or
 * removed invited again with the grants added; recorded `member.invited` with its notice. Answers
 * the Member as the caller reads them and what it did.
 */
async function inviteOne(
  ctx: OperationContext,
  input: { email: string; display_name?: string | undefined; grants: unknown[] },
  grants: { roleId: string; projectId: string | null }[],
  existing: Existing,
): Promise<{
  member: z.input<typeof MemberRow>;
  outcome: (typeof contracts.inviteOutcomes)[number];
}> {
  const scope = scopeOf(ctx);
  let memberId: string;
  if (existing) {
    const claims = placeholder(input.email);
    // A Member still invited is invited again, with the grants asked for added to theirs.
    // One removed is invited again, which takes managing members, as the database also holds
    // (review R2-5).
    if (existing.status === "removed")
      await permittedOrRefused(
        ctx.tx.execute(
          sql`UPDATE members SET status = 'invited', idp_issuer = ${claims.issuer}, idp_subject = ${claims.subject}
               WHERE id = ${existing.id} AND status = 'removed'`,
        ),
        NO_LONGER_MANAGES,
      );
    // One still invited is the address's invitation: whoever signs in by other claims than the
    // address's, as a row planted for it would, takes none of these grants (review R3-4). The
    // System resets them, the invitation being the caller's to make.
    else
      await asSystem(ctx.tx, ctx.session, (tx) =>
        tx.execute(
          sql`UPDATE members SET idp_issuer = ${claims.issuer}, idp_subject = ${claims.subject}
               WHERE id = ${existing.id} AND status = 'invited'
                 AND (idp_issuer, idp_subject) IS DISTINCT FROM (${claims.issuer}, ${claims.subject})`,
        ),
      );
    await grantedOrRefused(ctx.tx, scope, existing.id, grants);
    memberId = existing.id;
  } else {
    // A Member is made only by whoever manages members or the System (review R3-4): the System
    // writes it for whoever the service let invite, and the caller grants as they may.
    const created = await asSystem(ctx.tx, ctx.session, (tx) =>
      insertMemberRows(tx, {
        email: input.email,
        displayName: input.display_name ?? nameFromEmail(input.email),
        now: ctx.now,
        organizationId: scope.organizationId,
        by: ctx.actor.id,
      }),
    );
    await grantedOrRefused(ctx.tx, scope, created.memberId, grants);
    memberId = created.memberId;
  }
  // Recorded first, so the row answered says when they were last invited.
  const { email } = await exactlyOne<{ email: string }>(
    ctx.tx,
    sql`SELECT email FROM members WHERE id = ${memberId}`,
    "member",
  );
  const invitation = await record(
    ctx,
    "member.invited",
    "member",
    memberId,
    // Whether the name was typed, so a name OfRecord made from the address alone gives way to the
    // identity provider's at first sign-in (owner, 27 October; review R2-S2).
    {
      email,
      returning: existing?.status === "removed",
      grants: input.grants,
      // Only where this invitation wrote the name: a member invited again keeps theirs (R3-N2).
      ...(existing ? {} : { named: input.display_name !== undefined }),
    },
    { memberId },
  );
  const member = await memberRow(ctx, memberId);
  await createNotice(ctx.tx, scope, {
    kind: "invited",
    key: noticeKey.invited(invitation),
    actorId: member.actor_id,
    projectId: null,
    caseId: null,
    assignmentId: null,
    detail: { by_actor_id: ctx.actor.id },
  });
  const outcome = !existing
    ? "invited"
    : existing.status === "removed"
      ? "returned"
      : "invited_again";
  return { member, outcome };
}

const inviteMember = implement(contracts.inviteMember, {
  scope: "handler",
  async handler(ctx, input) {
    const grants = await checkedGrants(ctx, input.grants, (i) => ["grants", i, "project_id"]);
    await lockInvitations(ctx, grants);
    await refuseInvited(ctx.tx, input.email.toLowerCase());
    const existing = await existingMember(ctx, input.email);
    if (existing?.status === "removed" && !ctx.permissions.holds(MANAGE_MEMBERS, null))
      throw notPermitted();
    if (existing?.status === "active") {
      const message = `${existing.display_name} is already a member. Grant them a role instead.`;
      throw new ServiceError("conflict", message);
    }
    return (await inviteOne(ctx, input, grants, existing)).member;
  },
});

/**
 * Invites several addresses with the same grants as one act (wave 7, admin walkthrough 2.3): every
 * address is checked before anything is written and every problem answered at once, at its
 * `emails.<i>`, so each is invited or none is.
 */
const inviteMembers = implement(contracts.inviteMembers, {
  scope: "handler",
  async handler(ctx, input) {
    const grants = await checkedGrants(ctx, input.grants, (i) => ["grants", i, "project_id"]);
    const firsts = new Map<string, number>();
    input.emails.forEach((e, i) => {
      if (!firsts.has(e.toLowerCase())) firsts.set(e.toLowerCase(), i);
    });
    const issues: Issue[] = [];
    if (input.display_name !== undefined && firsts.size > 1)
      issues.push({ path: ["display_name"], message: "A name is for one address." });
    await lockInvitations(ctx, grants);
    const checked: { email: string; existing: Existing }[] = [];
    for (const [, i] of firsts) {
      const email = input.emails[i] as string;
      const existing = await existingMember(ctx, email);
      const problem = await invitationProblem(ctx, email, existing);
      if (problem) issues.push({ path: ["emails", i], message: problem });
      checked.push({ email, existing });
    }
    if (issues.length) throw invalidFields(issues);
    const items = [];
    for (const { email, existing } of checked) {
      const one = { email, display_name: input.display_name, grants: input.grants };
      const { member, outcome } = await inviteOne(ctx, one, grants, existing);
      items.push({ email: member.email, outcome, member });
    }
    return { items };
  },
});

const removeMember = implement(contracts.removeMember, {
  scope: "organization",
  async handler(ctx, input) {
    await lockAdministrators(ctx, [{ projectId: null }], NO_LONGER_MANAGES);
    const before = await one<{ status: string }>(
      ctx.tx,
      sql`SELECT status FROM members WHERE id = ${input.member_id}`,
    );
    if (!before) throw notFound("That member was not found.");
    if (before.status === "removed") return memberRow(ctx, input.member_id);
    const removedActor = await keepingAnAdministrator(
      exactlyOne<{ actor_id: string }>(
        ctx.tx,
        sql`UPDATE members SET status = 'removed' WHERE id = ${input.member_id} RETURNING actor_id`,
        "member",
      ),
      NO_LONGER_MANAGES,
    );
    const revoked = await keepingAnAdministrator(
      rows<{ id: string }>(
        ctx.tx,
        sql`UPDATE role_grants SET revoked_at = ${ctx.now}
             WHERE member_id = ${input.member_id} AND revoked_at IS NULL RETURNING id`,
      ),
      NO_LONGER_MANAGES,
    );
    await ctx.tx.execute(
      sql`UPDATE sessions SET revoked_at = ${ctx.now}
           WHERE actor_id = (SELECT actor_id FROM members WHERE id = ${input.member_id}) AND revoked_at IS NULL`,
    );
    // Their own read-only grants end (static review N-revoke): as themself, whose rows they are.
    const grants = await asActor(ctx.tx, removedActor.actor_id, (tx) =>
      endConnectionsOf(tx, removedActor.actor_id, ctx.now),
    );
    // Their chat accounts stop deciding as them too (ADR 0014).
    const chat = await revokeIdentitiesOf(ctx.tx, scopeOf(ctx), removedActor.actor_id);
    // And their webhooks, which deliver what they read (static review B14).
    const webhooks = await turnOffWebhooksOf(ctx.tx, removedActor.actor_id, ctx.now);
    ctx.emit(
      webhooks.map((id) => ({
        type: "webhook.changed",
        subjectId: id,
        projectId: null,
        payload: {},
      })),
    );
    if (before.status === "active") await requireAnAdministrator(ctx.tx);
    // A Member change reaches every Project: a `members` policy may name them anywhere.
    if (before.status === "active")
      await reprojectForGrants(ctx.tx, scopeOf(ctx), [{ projectId: null }]);
    await record(
      ctx,
      "member.removed",
      "member",
      input.member_id,
      {
        revoked_grant_ids: revoked.map((g) => g.id),
        ...(chat ? { revoked_chat_identities: chat } : {}),
        ...(webhooks.length ? { webhooks_turned_off: webhooks.length } : {}),
        ...(grants ? { account_connections_ended: grants } : {}),
      },
      { memberId: input.member_id },
    );
    return memberRow(ctx, input.member_id);
  },
});

const listRoleGrants = implement(contracts.listRoleGrants, {
  scope: "organization",
  handler: (ctx, { member_id, project_id, ...input }) =>
    idPage<z.input<typeof RoleGrantRow>>(
      ctx.tx,
      input,
      contracts.listRoleGrants.name,
      sql`${grantColumns} FROM role_grants`,
      sql`organization_id = ${ctx.session.organizationId} AND revoked_at IS NULL
        AND ${member_id ? sql`member_id = ${member_id}` : sql`true`}
        AND ${project_id ? sql`(project_id = ${project_id} OR project_id IS NULL)` : sql`true`}`,
    ),
});

const grantRole = implement(contracts.grantRole, {
  scope: "handler",
  async handler(ctx, input) {
    // Shared, so a removal crossing this grant waits for it and then revokes it, or comes first.
    const member = await one<{ status: string }>(
      ctx.tx,
      sql`SELECT status FROM members WHERE id = ${input.member_id} FOR SHARE`,
    );
    if (!member) throw notFound("That member was not found.");
    const grants = await checkedGrants(ctx, [input], () => ["project_id"]);
    if (member.status === "removed") {
      throw invalidFields([
        { path: ["member_id"], message: "That member was removed. Invite them again." },
      ]);
    }
    const [done] = (await grantedOrRefused(ctx.tx, scopeOf(ctx), input.member_id, grants)) as [
      { id: string; added: boolean },
    ];
    const { member_id, role_id, project_id } = input;
    if (done.added)
      await record(
        ctx,
        "role.granted",
        "role_grant",
        done.id,
        { member_id, role_id, project_id, ...(input.reason ? { reason: input.reason } : {}) },
        { memberId: member_id },
      );
    return { ...(await rowOf(ctx.tx, "role_grants", done.id)), added: done.added };
  },
});

const revokeRole = implement(contracts.revokeRole, {
  scope: "handler",
  async handler(ctx, input) {
    const grant = await one<{
      member_id: string;
      role_id: string;
      project_id: string | null;
      permissions: string[];
      member_status: string;
    }>(
      ctx.tx,
      sql`SELECT g.member_id, g.role_id, g.project_id, r.permissions, m.status AS member_status
            FROM role_grants g JOIN roles r ON r.id = g.role_id JOIN members m ON m.id = g.member_id
           WHERE g.id = ${input.role_grant_id} AND g.organization_id = ${ctx.session.organizationId}`,
    );
    if (!grant) throw notFound("That role grant was not found.");
    const { permissions, member_status, ...detail } = grant;
    requireAdministration(ctx, [{ projectId: grant.project_id }]);
    await lockAdministrators(ctx, [{ projectId: grant.project_id }]);
    const revoked = await keepingAnAdministrator(
      one(
        ctx.tx,
        sql`UPDATE role_grants SET revoked_at = ${ctx.now}
             WHERE id = ${input.role_grant_id} AND revoked_at IS NULL RETURNING id`,
      ),
    );
    // No row means it was already revoked: a caller who may not revoke it is refused by the row
    // policy, loudly (the owner's delegate, 2026-11-07).
    if (!revoked) return rowOf(ctx.tx, "role_grants", input.role_grant_id);
    if (grant.project_id === null && permissions.includes(MANAGE_MEMBERS))
      await requireAnAdministrator(ctx.tx);
    // As a grant does: only an active member's grants change who the open cases ask.
    // Held for the Undo window: an Undo's re-grant within it leaves nothing to re-route.
    if (member_status === "active")
      await reprojectForGrants(ctx.tx, scopeOf(ctx), [{ projectId: grant.project_id }], {
        runAt: new Date(ctx.now.getTime() + UNDO_HOLD_MS),
      });
    await record(
      ctx,
      "role.revoked",
      "role_grant",
      input.role_grant_id,
      { ...detail, ...(input.reason ? { reason: input.reason } : {}) },
      { memberId: grant.member_id },
    );
    return rowOf(ctx.tx, "role_grants", input.role_grant_id);
  },
});

/**
 * Changes a grant to another Role in the same place as one act (wave 7, admin walkthrough 3.1): the
 * old grant's `revoked_at` and the new one's `created_at` are the same instant, one `role.changed`
 * entry records it, and the re-routing waits out the Undo window as a revoke's does, so changing it
 * back inside the window re-routes nothing.
 */
const changeRole = implement(contracts.changeRole, {
  scope: "handler",
  async handler(ctx, input) {
    const grant = await one<{
      member_id: string;
      role_id: string;
      project_id: string | null;
      permissions: string[];
      member_status: string;
      revoked_at: string | null;
    }>(
      ctx.tx,
      sql`SELECT g.member_id, g.role_id, g.project_id, r.permissions, m.status AS member_status, g.revoked_at
            FROM role_grants g JOIN roles r ON r.id = g.role_id JOIN members m ON m.id = g.member_id
           WHERE g.id = ${input.role_grant_id} AND g.organization_id = ${ctx.session.organizationId}`,
    );
    if (!grant) throw notFound("That role grant was not found.");
    requireAdministration(ctx, [{ projectId: grant.project_id }]);
    if (grant.revoked_at !== null)
      throw invalidFields([
        { path: ["role_grant_id"], message: "That role was revoked meanwhile. Grant one instead." },
      ]);
    if (grant.member_status === "removed")
      throw invalidFields([
        { path: ["role_grant_id"], message: "That member was removed. Invite them again." },
      ]);
    if (grant.role_id === input.role_id)
      return { ...(await rowOf(ctx.tx, "role_grants", input.role_grant_id)), added: false };
    const [to] = await checkedGrants(
      ctx,
      [{ role_id: input.role_id, project_id: grant.project_id }],
      () => ["role_id"],
    );
    await lockAdministrators(ctx, [{ projectId: grant.project_id }]);
    // Re-routed once the Undo could no longer come, for the grant and the revoke alike.
    const hold = { runAt: new Date(ctx.now.getTime() + UNDO_HOLD_MS) };
    // Granted before the old grant is revoked, so an administrator changing their own grant still
    // holds the right to grant when the database checks it (review N11); one instant for both.
    const [made] = (await grantedOrRefused(
      ctx.tx,
      scopeOf(ctx),
      grant.member_id,
      [to as { roleId: string; projectId: string | null }],
      hold,
    )) as [{ id: string; added: boolean }];
    const revoked = await keepingAnAdministrator(
      one(
        ctx.tx,
        sql`UPDATE role_grants SET revoked_at = ${ctx.now}
             WHERE id = ${input.role_grant_id} AND revoked_at IS NULL RETURNING id`,
      ),
    );
    if (!revoked) throw new ServiceError("conflict", "That role grant changed. Try again.");
    if (grant.project_id === null && grant.permissions.includes(MANAGE_MEMBERS))
      await requireAnAdministrator(ctx.tx);
    if (grant.member_status === "active")
      await reprojectForGrants(ctx.tx, scopeOf(ctx), [{ projectId: grant.project_id }], hold);
    await record(
      ctx,
      "role.changed",
      "role_grant",
      made.id,
      {
        member_id: grant.member_id,
        project_id: grant.project_id,
        from_role_id: grant.role_id,
        role_id: input.role_id,
        from_grant_id: input.role_grant_id,
        ...(input.reason ? { reason: input.reason } : {}),
      },
      { memberId: grant.member_id },
    );
    return { ...(await rowOf(ctx.tx, "role_grants", made.id)), added: made.added };
  },
});

/**
 * What removing each member would change, read as the System as the re-routing reads every case:
 * the open cases with an open assignment that waits on them, and those where some requirement
 * waiting on them would then wait on no one else (no other open assignment of it names someone
 * else, or pools someone else it does not bar).
 */
const removalCounts = (tx: Tx, actorId: string) => {
  const actor = sql`${actorId}::uuid`;
  const someoneElse = sql`(o.assignee_actor_id IS NOT NULL AND o.assignee_actor_id <> ${actor})
    OR EXISTS (SELECT 1 FROM members m2 JOIN actors x ON x.id = m2.actor_id
                WHERE m2.actor_id <> ${actor} AND x.disabled_at IS NULL AND ${waitingOn(sql`m2.actor_id`, sql.raw("o"))})`;
  return exactlyOne<{ open_cases: number; unasked_cases: number }>(
    tx,
    sql`SELECT count(*)::int AS open_cases, count(*) FILTER (WHERE unasked)::int AS unasked_cases
        FROM (SELECT a.case_id, bool_or(NOT EXISTS (
                SELECT 1 FROM assignments o
                 WHERE o.case_requirement_id = a.case_requirement_id AND o.status = 'open'
                   AND (${someoneElse}))) AS unasked
              FROM assignments a JOIN cases c ON c.id = a.case_id AND c.final_state IS NULL
             WHERE a.status = 'open' AND ${waitingOn(actor)}
             GROUP BY a.case_id) asked`,
    "count",
  );
};

/**
 * One member as `list-members` answers them, and to who manages members, while they are not
 * removed, what removing them would change and the engine's sentence for it (wave 7, admin
 * walkthrough 3.5), as a participant's `disabling` is answered.
 */
const getMember = implement(contracts.getMember, {
  scope: "organization",
  async handler(ctx, input) {
    const found = await one(ctx.tx, sql`SELECT 1 FROM members WHERE id = ${input.member_id}`);
    if (!found) throw notFound("That member was not found.");
    const member = await memberRow(ctx, input.member_id);
    if (member.status === "removed" || !ctx.permissions.organization.has(MANAGE_MEMBERS))
      return { member, removing: null };
    const counts = await asSystem(ctx.tx, ctx.session, async (tx) => ({
      ...(await removalCounts(tx, member.actor_id)),
      ...(await exactlyOne<{ webhooks: number; chat_accounts: number }>(
        tx,
        sql`SELECT (SELECT count(*)::int FROM webhooks w WHERE w.owner_actor_id = ${member.actor_id} AND w.status = 'active' AND w.deleted_at IS NULL) AS webhooks,
                   (SELECT count(*)::int FROM chat_identities i WHERE i.actor_id = ${member.actor_id} AND i.revoked_at IS NULL) AS chat_accounts`,
        "count",
      )),
    }));
    return {
      member,
      removing: { ...counts, confirmation: removeConfirmation(member.display_name, counts) },
    };
  },
});

export const adminOperations = [
  createProject,
  updateProject,
  archiveProject,
  restoreProject,
  inviteMember,
  inviteMembers,
  getMember,
  removeMember,
  listRoleGrants,
  grantRole,
  revokeRole,
  changeRole,
];
