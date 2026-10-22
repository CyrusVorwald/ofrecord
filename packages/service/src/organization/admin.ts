import { refusals } from "@ofrecord/engine";
import type { Issue, MemberRow, ProjectRow, RoleGrantRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { type AuditEntry, type AuditKind, audit } from "../audit/log.ts";
import { revokeIdentitiesOf } from "../chat/identities.ts";
import { endConnectionsOf } from "../connections/grants.ts";
import { invalidFields, notFound, notPermitted, refused, ServiceError } from "../errors.ts";
import { createNotice, noticeKey } from "../notifications/index.ts";
import { idPage } from "../pagination.ts";
import { refuseInvited } from "../participants.ts";
import { asActor, asSystem, holdersOf } from "../permissions.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one, rows, type Tx } from "../session/index.ts";
import { lockTx, uuidArray } from "../sql.ts";
import { turnOffWebhooksOf } from "../webhooks/owners.ts";
import {
  addGrants,
  insertMember,
  insertProject,
  nameFromEmail,
  placeholder,
  REVOKE_HOLD_MS,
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

type AdministrationSubject = "member" | "role_grant" | "project" | "organization";

/**
 * What an administration event says, so a reader checks again only what it changes for them
 * (apps/web/src/lib/sync.ts), as Linear tells a client of its own sync groups alone: a Member's
 * change names the Member's Actor, a grant's names its Member's Actor and Project, both at the
 * Organization level, so the Member hears of it even once the change hides the Project from them; a
 * Project's is the Project's own, read by whoever sees it, and says `archived` when it was archived
 * or restored; the Organization's names nothing.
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
  if (subjectKind === "organization") return { projectId: null, payload: {} };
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
  if (ctx.permissions.organization.has(MANAGE_MEMBERS)) return;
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
      issues.push({ path: pathOf(i), message: `${role.name} is granted across the organization.` });
    return { roleId: g.role_id, projectId: g.project_id };
  });
  requireAdministration(ctx, checked);
  if (issues.length) throw invalidFields(issues);
  return checked;
}

/** Serializes the writes that could leave no administrator, and invitations, so each sees the other's commit. */
const lockAdministrators = (ctx: OperationContext) =>
  lockTx(ctx.tx, "administrators", ctx.session.organizationId);

/** Refuses unless an active Member still holds `org.members.manage` across the Organization. */
async function requireAnAdministrator(tx: Tx): Promise<void> {
  if ((await holdersOf(tx, MANAGE_MEMBERS)).length === 0) {
    throw refused({
      code: "last-administrator",
      message: "This would leave no active member who can manage members.",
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
  async handler(ctx, input) {
    // The row lock `start-case` takes too, so no case starts while the open ones are counted.
    const project = await exactlyOne<{ name: string }>(
      ctx.tx,
      sql`SELECT name FROM projects WHERE id = ${input.project_id} FOR UPDATE`,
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

const inviteMember = implement(contracts.inviteMember, {
  scope: "handler",
  async handler(ctx, input) {
    const grants = await checkedGrants(ctx, input.grants, (i) => ["grants", i, "project_id"]);
    const scope = scopeOf(ctx);
    await lockAdministrators(ctx);
    // An address invited for a Party cannot be a Member's too (2).
    await lockTx(ctx.tx, "participants", ctx.session.organizationId);
    await refuseInvited(ctx.tx, input.email.toLowerCase());
    const existing = await one<{ id: string; status: string; display_name: string }>(
      ctx.tx,
      sql`SELECT m.id, m.status, a.display_name FROM members m JOIN actors a ON a.id = m.actor_id
           WHERE lower(m.email) = ${input.email.toLowerCase()}`,
    );
    let memberId: string;
    if (existing) {
      if (existing.status === "removed" && !ctx.permissions.organization.has(MANAGE_MEMBERS))
        throw notPermitted();
      const claims = placeholder(input.email);
      // A Member still invited is invited again, with the grants asked for added to theirs.
      const invited = await one(
        ctx.tx,
        sql`UPDATE members SET status = 'invited', idp_issuer = ${claims.issuer}, idp_subject = ${claims.subject}
             WHERE id = ${existing.id} AND status IN ('removed', 'invited') RETURNING id`,
      );
      if (!invited) {
        const message = `${existing.display_name} is already a member. Grant them a role instead.`;
        throw new ServiceError("conflict", message);
      }
      await addGrants(ctx.tx, scope, existing.id, grants);
      memberId = existing.id;
    } else {
      const created = await insertMember(ctx.tx, {
        email: input.email,
        displayName: input.display_name ?? nameFromEmail(input.email),
        grants,
        now: ctx.now,
        organizationId: scope.organizationId,
        by: ctx.actor.id,
      });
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
      { email, returning: existing?.status === "removed", grants: input.grants },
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
    return member;
  },
});

const removeMember = implement(contracts.removeMember, {
  scope: "organization",
  async handler(ctx, input) {
    await lockAdministrators(ctx);
    const before = await one<{ status: string }>(
      ctx.tx,
      sql`SELECT status FROM members WHERE id = ${input.member_id}`,
    );
    if (!before) throw notFound("That member was not found.");
    if (before.status === "removed") return memberRow(ctx, input.member_id);
    const removedActor = await exactlyOne<{ actor_id: string }>(
      ctx.tx,
      sql`UPDATE members SET status = 'removed' WHERE id = ${input.member_id} RETURNING actor_id`,
      "member",
    );
    const revoked = await rows<{ id: string }>(
      ctx.tx,
      sql`UPDATE role_grants SET revoked_at = ${ctx.now}
           WHERE member_id = ${input.member_id} AND revoked_at IS NULL RETURNING id`,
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
    const [done] = (await addGrants(ctx.tx, scopeOf(ctx), input.member_id, grants)) as [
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
    return rowOf(ctx.tx, "role_grants", done.id);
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
    await lockAdministrators(ctx);
    const revoked = await one(
      ctx.tx,
      sql`UPDATE role_grants SET revoked_at = ${ctx.now}
           WHERE id = ${input.role_grant_id} AND revoked_at IS NULL RETURNING id`,
    );
    if (!revoked) return rowOf(ctx.tx, "role_grants", input.role_grant_id);
    if (grant.project_id === null && permissions.includes(MANAGE_MEMBERS))
      await requireAnAdministrator(ctx.tx);
    // As a grant does: only an active member's grants change who the open cases ask.
    // Held for the Undo window: an Undo's re-grant within it leaves nothing to re-route.
    if (member_status === "active")
      await reprojectForGrants(ctx.tx, scopeOf(ctx), [{ projectId: grant.project_id }], {
        runAt: new Date(ctx.now.getTime() + REVOKE_HOLD_MS),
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

export const adminOperations = [
  createProject,
  updateProject,
  archiveProject,
  restoreProject,
  inviteMember,
  removeMember,
  listRoleGrants,
  grantRole,
  revokeRole,
];
