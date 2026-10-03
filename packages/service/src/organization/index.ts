import type { ActorRow, MemberRow, ProjectRow, RoleRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { notFound } from "../errors.ts";
import { pagedRows } from "../pagination.ts";
import { implement } from "../registry/definition.ts";
import { one } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { adminOperations, projectColumns } from "./admin.ts";

/** Organization group (docs/api-surface.md, Organization). */
export const whoami = implement(contracts.whoami, {
  scope: "organization",
  async handler(ctx) {
    const organization = await one<{ id: string; name: string; slug: string }>(
      ctx.tx,
      sql`SELECT id, name, slug FROM organizations WHERE id = ${ctx.session.organizationId}`,
    );
    if (!organization) throw notFound("That organization was not found.");
    const member = await one<{ id: string; email: string }>(
      ctx.tx,
      sql`SELECT id, email FROM members WHERE actor_id = ${ctx.actor.id}`,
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

export const listMembers = implement(contracts.listMembers, {
  scope: "organization",
  async handler(ctx, input) {
    return pagedRows<z.input<typeof MemberRow>>(
      ctx.tx,
      input,
      contracts.listMembers.name,
      sql`m.id`,
      (p) => sql`SELECT m.id, m.actor_id, m.email, a.display_name, m.status, m.created_at
            FROM members m JOIN actors a ON a.id = m.actor_id WHERE ${p.after} ${p.tail}`,
    );
  },
});

/**
 * The Actor directory: every Actor of the Organization, the System Actor included, so a client
 * names the bare Actor ids other reads carry. `ids` narrows it to those Actors.
 */
export const listActors = implement(contracts.listActors, {
  scope: "organization",
  async handler(ctx, input) {
    const ids = input.ids;
    return pagedRows<z.input<typeof ActorRow>>(
      ctx.tx,
      input,
      contracts.listActors.name,
      sql`id`,
      (p) => sql`SELECT id, kind, display_name, disabled_at FROM actors
           WHERE organization_id = ${ctx.session.organizationId}
             AND ${ids ? sql`id = ANY(${uuidArray(ids)})` : sql`true`}
             AND ${p.after} ${p.tail}`,
    );
  },
});

export const listRoles = implement(contracts.listRoles, {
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

export const listProjects = implement(contracts.listProjects, {
  scope: "organization",
  async handler(ctx, input) {
    return pagedRows<z.input<typeof ProjectRow>>(
      ctx.tx,
      input,
      contracts.listProjects.name,
      sql`id`,
      (p) => sql`SELECT ${projectColumns} FROM projects
           WHERE id = ANY((SELECT visible_project_ids())::uuid[])
             AND (${input.include_archived === true} OR archived_at IS NULL) AND ${p.after} ${p.tail}`,
    );
  },
});

export const getProject = implement(contracts.getProject, {
  scope: "project",
  async handler(ctx, input) {
    const project = await one<z.input<typeof ProjectRow>>(
      ctx.tx,
      sql`SELECT ${projectColumns} FROM projects
           WHERE id = ${input.project_id} AND id = ANY((SELECT visible_project_ids())::uuid[])`,
    );
    if (!project) throw notFound("That project was not found.");
    return project;
  },
});

export const organizationOperations = [
  whoami,
  listMembers,
  listActors,
  listRoles,
  listProjects,
  getProject,
  ...adminOperations,
];
