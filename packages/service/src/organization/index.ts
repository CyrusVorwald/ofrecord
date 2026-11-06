import type { ActorRow, MemberRow, ProjectRow, RoleRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { audit } from "../audit/log.ts";
import { invalidFields, notFound, notPermitted } from "../errors.ts";
import { idPage } from "../pagination.ts";
import { participantOperations } from "../participants.ts";
import { isPermission } from "../permissions.ts";
import { implement } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { textArray, uuidArray, visibleProject } from "../sql.ts";
import {
  adminOperations,
  lockAndRecheck,
  memberColumns,
  NO_LONGER_MANAGES_ORG,
  permittedOrRefused,
  projectColumns,
  seenBy,
} from "./admin.ts";
import { auditWatchOperations, projectDetail } from "./audit-watch.ts";
import { calendarOf } from "./calendar.ts";
import { homeOf, homeOperations, ownHomeView } from "./home.ts";
import { joinOperations } from "./join.ts";
import { memberExportOperations } from "./members-export.ts";
import { metaOperations } from "./meta.ts";
import { microsoftTenantOperations } from "./microsoft-tenant.ts";
import { profileOperations } from "./profile.ts";
import { settingsOperations } from "./settings.ts";
import { signInOperations } from "./sign-in.ts";

/** Organization group (docs/api-surface.md, Organization). */
const whoami = implement(contracts.whoami, {
  scope: "organization",
  async handler(ctx) {
    const organization = await one<{
      id: string;
      name: string;
      short_name: string | null;
      slug: string;
    }>(
      ctx.tx,
      sql`SELECT id, name, short_name, slug FROM organizations WHERE id = ${ctx.session.organizationId}`,
    );
    if (!organization) throw notFound("That organization was not found.");
    const member = await one<{
      id: string;
      email: string;
      time_zone: string | null;
      time_zone_chosen: boolean;
      single_key_shortcuts: boolean;
      time_format: "24h" | "12h";
      theme: "system" | "light" | "dark";
    }>(
      ctx.tx,
      sql`SELECT id, email, time_zone, time_zone_chosen, single_key_shortcuts, time_format, theme FROM members WHERE actor_id = ${ctx.actor.id}`,
    );
    return {
      actor: { id: ctx.actor.id, kind: ctx.actor.kind, display_name: ctx.actor.displayName },
      organization: {
        ...organization,
        time_zone:
          (await calendarOf(ctx.tx, { organizationId: organization.id }))?.timeZone ?? null,
      },
      member: member ? { ...member, home_view: await ownHomeView(ctx) } : null,
      home: await homeOf(ctx),
      channel: ctx.channel,
      permissions: {
        organization: [...ctx.permissions.organization].sort(),
        projects: ctx.permissions.projects(),
      },
    };
  },
});

const listMembers = implement(contracts.listMembers, {
  scope: "organization",
  async handler(ctx, input) {
    const found = await idPage<z.input<typeof MemberRow>>(
      ctx.tx,
      input,
      contracts.listMembers.name,
      sql`${memberColumns(ctx.now)} FROM members m JOIN actors a ON a.id = m.actor_id`,
      sql`true`,
      sql`m.id`,
    );
    return { ...found, items: found.items.map((row) => seenBy(ctx, row)) };
  },
});

/**
 * The Actor directory: every Actor of the Organization, the System Actor included, so a client
 * names the bare Actor ids other reads carry. `ids` narrows it to those Actors.
 */
const listActors = implement(contracts.listActors, {
  scope: "organization",
  handler: (ctx, { ids, ...input }) =>
    idPage<z.input<typeof ActorRow>>(
      ctx.tx,
      input,
      contracts.listActors.name,
      sql`id, kind, display_name, disabled_at FROM actors`,
      ids ? sql`id = ANY(${uuidArray(ids)})` : sql`true`,
    ),
});

/** A Role as its row holds it: `permissions` is text, which may name one no release knows. */
type StoredRole = Omit<z.input<typeof RoleRow>, "permissions"> & { permissions: string[] };

/** A Role as answered: only the permissions the product knows (`isPermission`). */
const answered = (role: StoredRole): z.input<typeof RoleRow> => ({
  ...role,
  permissions: role.permissions.filter(isPermission),
});

const listRoles = implement(contracts.listRoles, {
  scope: "organization",
  handler: async (ctx, input) => {
    const page = await idPage<StoredRole>(
      ctx.tx,
      input,
      contracts.listRoles.name,
      sql`id, name, permissions, is_builtin, created_at FROM roles`,
    );
    return { ...page, items: page.items.map(answered) };
  },
});

/**
 * Switches a permission on a Role of the home Organization (owner, 27 October): `project.export`
 * alone, never the Admin Role's, which holds every permission. Its holders are held to it from
 * their next request, since each reads its permissions afresh; an export of theirs not yet
 * downloaded is refused then. Recorded with what was added and what was taken away.
 */
const updateRole = implement(contracts.updateRole, {
  scope: "organization",
  async handler(ctx, input) {
    // After any demotion committed while this waited, as every administrator's write (review R4-1).
    await lockAndRecheck(ctx, (now) => now.organization.has("org.manage"), NO_LONGER_MANAGES_ORG);
    const role = await one<StoredRole>(
      ctx.tx,
      sql`SELECT id, name, permissions, is_builtin, created_at FROM roles
           WHERE id = ${input.role_id} AND organization_id = ${ctx.session.organizationId} FOR UPDATE`,
    );
    if (!role) throw notFound("That role was not found.");
    if (role.is_builtin && role.name === "Admin")
      throw invalidFields([
        { path: ["role_id"], message: "Admin holds every permission, so none is taken from it." },
      ]);
    const switched = Object.entries(input.permissions).filter(
      (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
    );
    const held = new Set(role.permissions);
    const added = switched.filter(([p, on]) => on && !held.has(p)).map(([p]) => p);
    const removed = switched.filter(([p, on]) => !on && held.has(p)).map(([p]) => p);
    if (added.length === 0 && removed.length === 0) return answered(role);
    // A role exports only where it reads, as the database's trigger holds (review R2-9).
    if (added.includes("project.export") && !held.has("project.read"))
      throw invalidFields([
        {
          path: ["permissions", "project.export"],
          message: `${role.name} reads no project, so it has nothing to export.`,
        },
      ]);
    const permissions = [...role.permissions.filter((p) => !removed.includes(p)), ...added];
    // The row policy matches no row for a caller who may no longer manage the organization, so a
    // change that wrote nothing is refused before anything is recorded (review R4-1).
    const changed = await permittedOrRefused(
      one<{ id: string }>(
        ctx.tx,
        sql`UPDATE roles SET permissions = ${textArray(permissions)} WHERE id = ${role.id} RETURNING id`,
      ),
      NO_LONGER_MANAGES_ORG,
    );
    if (!changed) throw notPermitted(NO_LONGER_MANAGES_ORG);
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "role.updated",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "role",
      subjectId: role.id,
      // The whole set before and after, so who could do what on a day reads from one entry (N2).
      detail: {
        role_id: role.id,
        role_name: role.name,
        added,
        removed,
        permissions_before: role.permissions,
        permissions_after: permissions,
      },
    });
    return answered({ ...role, permissions });
  },
});

const listProjects = implement(contracts.listProjects, {
  scope: "organization",
  handler: (ctx, input) =>
    idPage<z.input<typeof ProjectRow>>(
      ctx.tx,
      input,
      contracts.listProjects.name,
      sql`${projectColumns} FROM projects`,
      sql`${visibleProject} AND (${input.include_archived === true} OR archived_at IS NULL)`,
    ),
});

/**
 * How busy each project the caller sees is (wave 7, SA-10), each count under their row security: the
 * open cases they read, the processes not archived, and the members holding a role in the project.
 */
const listProjectCounts = implement(contracts.listProjectCounts, {
  scope: "organization",
  async handler(ctx) {
    const items = await rows<{
      project_id: string;
      open_cases: number;
      processes: number;
      people: number;
    }>(
      ctx.tx,
      sql`SELECT p.id AS project_id,
            (SELECT count(*)::int FROM cases c WHERE c.project_id = p.id AND c.final_state IS NULL) AS open_cases,
            (SELECT count(*)::int FROM processes r WHERE r.project_id = p.id AND r.archived_at IS NULL) AS processes,
            (SELECT count(DISTINCT g.member_id)::int FROM role_grants g JOIN members m ON m.id = g.member_id
              WHERE g.project_id = p.id AND g.revoked_at IS NULL AND m.status <> 'removed') AS people
          FROM projects p WHERE ${visibleProject}
          ORDER BY p.id`,
    );
    return { items };
  },
});

const getProject = implement(contracts.getProject, {
  scope: "project",
  handler: (ctx, input) => projectDetail(ctx.tx, input.project_id),
});

export const organizationOperations = [
  whoami,
  ...homeOperations,
  ...profileOperations,
  ...joinOperations,
  listMembers,
  listActors,
  listRoles,
  updateRole,
  listProjects,
  listProjectCounts,
  getProject,
  ...adminOperations,
  ...memberExportOperations,
  ...participantOperations,
  ...settingsOperations,
  ...microsoftTenantOperations,
  ...auditWatchOperations,
  ...signInOperations,
  ...metaOperations,
];
