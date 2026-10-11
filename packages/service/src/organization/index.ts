import type { ActorRow, MemberRow, ProjectRow, RoleRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { notFound } from "../errors.ts";
import { pagedRows } from "../pagination.ts";
import { participantOperations } from "../participants.ts";
import { implement } from "../registry/definition.ts";
import { one } from "../session/index.ts";
import { uuidArray, visibleProject } from "../sql.ts";
import { adminOperations, memberColumns, projectColumns } from "./admin.ts";
import { auditWatchOperations, projectDetail } from "./audit-watch.ts";
import { metaOperations } from "./meta.ts";
import { settingsOperations } from "./settings.ts";

/** Organization group (docs/api-surface.md, Organization). */
const whoami = implement(contracts.whoami, {
  scope: "organization",
  async handler(ctx) {
    const organization = await one<{ id: string; name: string; slug: string }>(
      ctx.tx,
      sql`SELECT id, name, slug FROM organizations WHERE id = ${ctx.session.organizationId}`,
    );
    if (!organization) throw notFound("That organization was not found.");
    const member = await one<{ id: string; email: string; time_zone: string | null }>(
      ctx.tx,
      sql`SELECT id, email, time_zone FROM members WHERE actor_id = ${ctx.actor.id}`,
    );
    return {
      actor: { id: ctx.actor.id, kind: ctx.actor.kind, display_name: ctx.actor.displayName },
      organization,
      member: member ?? null,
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
    return pagedRows<z.input<typeof MemberRow>>(
      ctx.tx,
      input,
      contracts.listMembers.name,
      sql`m.id`,
      (p) => sql`SELECT ${memberColumns}
            FROM members m JOIN actors a ON a.id = m.actor_id WHERE ${p.after} ${p.tail}`,
    );
  },
});

/**
 * The Actor directory: every Actor of the Organization, the System Actor included, so a client
 * names the bare Actor ids other reads carry. `ids` narrows it to those Actors.
 */
const listActors = implement(contracts.listActors, {
  scope: "organization",
  async handler(ctx, input) {
    const ids = input.ids;
    return pagedRows<z.input<typeof ActorRow>>(
      ctx.tx,
      input,
      contracts.listActors.name,
      sql`id`,
      (p) => sql`SELECT id, kind, display_name, disabled_at FROM actors
           WHERE ${ids ? sql`id = ANY(${uuidArray(ids)})` : sql`true`}
             AND ${p.after} ${p.tail}`,
    );
  },
});

const listRoles = implement(contracts.listRoles, {
  scope: "organization",
  async handler(ctx, input) {
    return pagedRows<z.input<typeof RoleRow>>(
      ctx.tx,
      input,
      contracts.listRoles.name,
      sql`id`,
      (p) =>
        sql`SELECT id, name, permissions, is_builtin, created_at FROM roles WHERE ${p.after} ${p.tail}`,
    );
  },
});

const listProjects = implement(contracts.listProjects, {
  scope: "organization",
  async handler(ctx, input) {
    return pagedRows<z.input<typeof ProjectRow>>(
      ctx.tx,
      input,
      contracts.listProjects.name,
      sql`id`,
      (p) => sql`SELECT ${projectColumns} FROM projects
           WHERE ${visibleProject}
             AND (${input.include_archived === true} OR archived_at IS NULL) AND ${p.after} ${p.tail}`,
    );
  },
});

const getProject = implement(contracts.getProject, {
  scope: "project",
  handler: (ctx, input) => projectDetail(ctx.tx, input.project_id),
});

export const organizationOperations = [
  whoami,
  listMembers,
  listActors,
  listRoles,
  listProjects,
  getProject,
  ...adminOperations,
  ...participantOperations,
  ...settingsOperations,
  ...auditWatchOperations,
  ...metaOperations,
];
