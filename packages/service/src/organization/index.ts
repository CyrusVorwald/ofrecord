import { sql } from "drizzle-orm";
import { z } from "zod";
import { notFound } from "../errors.ts";
import { decodeCursor, page, pageInput, toPage } from "../pagination.ts";
import { defineOperation } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";

/** Organization group (docs/api-surface.md, Organization). Row shapes are table rows in wire casing. */
export const MemberRow = z.object({
  id: z.string(),
  actor_id: z.string(),
  email: z.string(),
  display_name: z.string(),
  status: z.enum(["invited", "active", "removed"]),
  created_at: z.string(),
});

export const RoleRow = z.object({
  id: z.string(),
  name: z.string(),
  permissions: z.array(z.string()),
  is_builtin: z.boolean(),
  created_at: z.string(),
});

export const ProjectRow = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  archived_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const whoami = defineOperation({
  name: "whoami",
  group: "organization",
  kind: "read",
  scope: "organization",
  tier: 1,
  method: "GET",
  path: "/whoami",
  input: z.object({}),
  output: z.object({
    actor: z.object({ id: z.string(), kind: z.string(), display_name: z.string() }),
    organization: z.object({ id: z.string(), name: z.string(), slug: z.string() }),
    member: z.object({ id: z.string(), email: z.string() }).nullable(),
    channel: z.string(),
    permissions: z.object({
      organization: z.array(z.string()),
      projects: z.record(z.string(), z.array(z.string())),
    }),
  }),
  permissions: [],
  phase: 1,
  description: "Who is signed in, in which organization, and what they may do.",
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
    const grants = await rows<{ project_id: string | null; permissions: string[] }>(
      ctx.tx,
      sql`SELECT rg.project_id, r.permissions FROM role_grants rg
           JOIN roles r ON r.id = rg.role_id JOIN members m ON m.id = rg.member_id
          WHERE m.actor_id = ${ctx.actor.id} AND m.status = 'active' AND rg.revoked_at IS NULL AND rg.project_id IS NOT NULL`,
    );
    const projects: Record<string, string[]> = {};
    for (const g of grants) {
      const id = g.project_id as string;
      projects[id] = [...new Set([...(projects[id] ?? []), ...g.permissions])].sort();
    }
    return {
      actor: { id: ctx.actor.id, kind: ctx.actor.kind, display_name: ctx.actor.displayName },
      organization,
      member: member ?? null,
      channel: ctx.channel,
      permissions: { organization: [...ctx.permissions.organization].sort(), projects },
    };
  },
});

export const listMembers = defineOperation({
  name: "list-members",
  group: "organization",
  kind: "read",
  scope: "organization",
  tier: 1,
  method: "GET",
  path: "/members",
  input: z.object(pageInput),
  output: page(MemberRow),
  permissions: [],
  phase: 1,
  description: "The members of the organization.",
  async handler(ctx, input) {
    const after = decodeCursor(input.cursor);
    const items = await rows<z.input<typeof MemberRow>>(
      ctx.tx,
      sql`SELECT m.id, m.actor_id, m.email, a.display_name, m.status, m.created_at
            FROM members m JOIN actors a ON a.id = m.actor_id
           WHERE (${after}::uuid IS NULL OR m.id > ${after}::uuid)
           ORDER BY m.id LIMIT ${input.limit + 1}`,
    );
    return toPage(items, input.limit);
  },
});

export const listRoles = defineOperation({
  name: "list-roles",
  group: "organization",
  kind: "read",
  scope: "organization",
  tier: 1,
  method: "GET",
  path: "/roles",
  input: z.object(pageInput),
  output: page(RoleRow),
  permissions: [],
  phase: 1,
  description: "The roles of the organization and the permissions each grants.",
  async handler(ctx, input) {
    const after = decodeCursor(input.cursor);
    const items = await rows<z.input<typeof RoleRow>>(
      ctx.tx,
      sql`SELECT id, name, permissions, is_builtin, created_at FROM roles
           WHERE (${after}::uuid IS NULL OR id > ${after}::uuid) ORDER BY id LIMIT ${input.limit + 1}`,
    );
    return toPage(items, input.limit);
  },
});

const projectColumns = sql`id, name, slug, archived_at, created_at, updated_at`;

export const listProjects = defineOperation({
  name: "list-projects",
  group: "organization",
  kind: "read",
  scope: "organization",
  tier: 1,
  method: "GET",
  path: "/projects",
  input: z.object(pageInput),
  output: page(ProjectRow),
  permissions: [],
  phase: 1,
  description: "The projects the caller can see.",
  async handler(ctx, input) {
    const after = decodeCursor(input.cursor);
    const items = await rows<z.input<typeof ProjectRow>>(
      ctx.tx,
      sql`SELECT ${projectColumns} FROM projects
           WHERE id = ANY((SELECT visible_project_ids())::uuid[])
             AND (${after}::uuid IS NULL OR id > ${after}::uuid) ORDER BY id LIMIT ${input.limit + 1}`,
    );
    return toPage(items, input.limit);
  },
});

export const getProject = defineOperation({
  name: "get-project",
  group: "organization",
  kind: "read",
  scope: "project",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}",
  input: z.object({ project_id: z.string() }),
  output: ProjectRow,
  permissions: ["project.read"],
  phase: 1,
  description: "One project.",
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

export const organizationOperations = [whoami, listMembers, listRoles, listProjects, getProject];
