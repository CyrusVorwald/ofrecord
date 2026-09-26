import { sql } from "drizzle-orm";
import { notFound, notPermitted } from "./errors.ts";
import { rows, type Tx } from "./session/index.ts";
import { uuidArray } from "./sql.ts";

/**
 * Operation permission is checked in the service against Role grants (ADR 0008). A grant with a null
 * Project applies to every Project of the Organization; a Project grant to that Project only. A
 * Project the Actor holds nothing in is not found, never forbidden (docs/api-surface.md).
 */
export interface EffectivePermissions {
  organization: ReadonlySet<string>;
  project(projectId: string): ReadonlySet<string>;
  require(permission: string, projectId: string | null): void;
  /**
   * The check for a row that may be Organization-level (DECISIONS.md): reading needs `project.read`
   * in the row's Project and nothing at the Organization level, which every Project reads; writing
   * a definition needs `project.definitions.manage` in the Project or `org.definitions.manage` for
   * an Organization-level row; writing content needs `project.write` in the Project or
   * `org.definitions.manage` for an Organization-level row.
   */
  requireOn(projectId: string | null, access: RowAccess): void;
  /** The Projects whose rows a list may show: every visible one when a permission is held Organization-wide, else those granted. */
  projectFilter(permission: string, column?: ReturnType<typeof sql>): ReturnType<typeof sql>;
}

export type RowAccess = "read" | "write" | "definitions";

const permissionFor = (projectId: string | null, access: RowAccess): string | null => {
  if (access === "read") return projectId === null ? null : "project.read";
  if (projectId === null) return "org.definitions.manage";
  return access === "definitions" ? "project.definitions.manage" : "project.write";
};

export async function effectivePermissions(tx: Tx, actorId: string): Promise<EffectivePermissions> {
  const grants = await rows<{ project_id: string | null; permissions: string[] }>(
    tx,
    sql`SELECT rg.project_id, r.permissions
          FROM role_grants rg
          JOIN roles r ON r.id = rg.role_id AND r.organization_id = rg.organization_id
          JOIN members m ON m.id = rg.member_id AND m.organization_id = rg.organization_id
         WHERE m.actor_id = ${actorId} AND m.status = 'active' AND rg.revoked_at IS NULL`,
  );
  const organization = new Set<string>();
  const byProject = new Map<string, Set<string>>();
  for (const g of grants) {
    if (g.project_id === null) for (const p of g.permissions) organization.add(p);
    else {
      const set = byProject.get(g.project_id) ?? new Set<string>();
      for (const p of g.permissions) set.add(p);
      byProject.set(g.project_id, set);
    }
  }
  const project = (projectId: string): ReadonlySet<string> =>
    new Set([...organization, ...(byProject.get(projectId) ?? [])]);
  const require = (permission: string, projectId: string | null): void => {
    if (projectId === null) {
      if (!organization.has(permission)) throw notPermitted();
      return;
    }
    if (organization.size === 0 && !byProject.has(projectId))
      throw notFound("That project was not found.");
    if (!project(projectId).has(permission)) throw notPermitted();
  };
  return {
    organization,
    project,
    require,
    requireOn(projectId, access) {
      const permission = permissionFor(projectId, access);
      if (permission !== null) require(permission, projectId);
    },
    projectFilter(permission, column = sql`project_id`) {
      if (organization.has(permission)) return sql`true`;
      const ids = [...byProject.entries()]
        .filter(([, set]) => set.has(permission))
        .map(([id]) => id);
      return ids.length === 0 ? sql`false` : sql`${column} = ANY(${uuidArray(ids)})`;
    },
  };
}

/** The built-in Roles every Organization starts with (docs/tenancy-and-authorization.md, Roles). */
export const builtinRoles = {
  Admin: [
    "org.manage",
    "org.members.manage",
    "org.definitions.manage",
    "org.audit.read",
    "project.manage",
    "project.definitions.manage",
    "project.read",
    "project.write",
    "project.assignments.complete",
    "project.assignments.manage",
    "project.route",
    "project.waive",
    "project.audit_package.generate",
  ],
  Contributor: ["project.read", "project.write", "project.assignments.complete"],
  Viewer: ["project.read", "project.audit_package.generate"],
} as const;

/** Every named permission: the Admin Role holds them all. */
export const allPermissions: readonly string[] = builtinRoles.Admin;

/**
 * The system Actor holds every named permission in its Organization, so a check that looks for one
 * by name, such as the engine's `project.route`, passes for it as the service's own checks do.
 */
export const systemPermissions = (): EffectivePermissions => {
  const all: ReadonlySet<string> = new Set(allPermissions);
  return {
    organization: all,
    project: () => all,
    require: () => {},
    requireOn: () => {},
    projectFilter: () => sql`true`,
  };
};
