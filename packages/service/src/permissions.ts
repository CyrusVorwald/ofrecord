import { uuidv7 } from "@ofrecord/db/ids";
import { settingNames } from "@ofrecord/db/session";
import { type PermissionName, permissionNames } from "@ofrecord/schemas/lists";
import { type SQL, sql } from "drizzle-orm";
import { notFound, notPermitted } from "./errors.ts";
import type { Scope } from "./scope.ts";
import { exactlyOne, one, rows, type Tx } from "./session/index.ts";
import { uuidArray } from "./sql.ts";

/**
 * Operation permission is checked in the service against Role grants and the Check Actor's actor grants (ADR 0008). A grant with a null
 * Project applies to every Project of the Organization; a Project grant to that Project only. A
 * Project the Actor holds nothing in is not found, never forbidden (docs/api-surface.md).
 */
export interface EffectivePermissions {
  organization: ReadonlySet<PermissionName>;
  project(projectId: string): ReadonlySet<PermissionName>;
  require(permission: PermissionName, projectId: string | null): void;
  /**
   * The check for a row that may be Organization-level (DECISIONS.md): reading needs `project.read`
   * in the row's Project and nothing at the Organization level, which every Project reads; writing
   * a definition needs `project.definitions.manage` in the Project or `org.definitions.manage` for
   * an Organization-level row; writing content needs `project.write` in the Project or
   * `org.definitions.manage` for an Organization-level row.
   */
  requireOn(projectId: string | null, access: RowAccess): void;
  /** The Projects whose rows a list may show: every visible one when a permission is held Organization-wide, else those granted. */
  projectFilter(
    permission: PermissionName,
    column?: ReturnType<typeof sql>,
  ): ReturnType<typeof sql>;
  /** The permissions granted in each Project by a Project grant, sorted; Organization-wide grants are in `organization`. */
  projects(): Record<string, PermissionName[]>;
}

const named: ReadonlySet<string> = new Set(permissionNames);
/**
 * Whether a stored name is one of the product's permissions: a Role's `permissions` column is text,
 * so a name no release knows is dropped where it is read, never answered or checked against.
 */
export const isPermission = (p: string): p is PermissionName => named.has(p);

/** The Organization's System Actor, which records what no person did; absent when not visible. */
export async function systemActorOf(
  tx: Tx,
  organizationId: string,
): Promise<{ id: string; displayName: string } | undefined> {
  const found = await one<{ system_actor_id: string; display_name: string }>(
    tx,
    sql`SELECT o.system_actor_id, a.display_name FROM organizations o JOIN actors a ON a.id = o.system_actor_id WHERE o.id = ${organizationId}`,
  );
  return found && { id: found.system_actor_id, displayName: found.display_name };
}

/**
 * Creates the Check Actor with the first Process version that sets a Check to `decide`
 * (docs/assisted-submission.md, Deciding), not a Member, and grants it
 * `project.assignments.complete` on that version's Project once, each by `scope`'s Actor: a grant
 * revoked there is never made again, and of two saves at once the second finds the grant in force
 * and adds none.
 */
export async function ensureCheckActor(tx: Tx, scope: Scope, projectId: string): Promise<void> {
  await tx.execute(
    sql`INSERT INTO actors (id, organization_id, kind, display_name, created_at, created_by_actor_id)
        VALUES (${uuidv7()}, ${scope.organizationId}, 'check', 'Automated check', ${scope.now}, ${scope.actorId})
        ON CONFLICT (organization_id) WHERE kind = 'check' DO NOTHING`,
  );
  await tx.execute(
    sql`INSERT INTO actor_grants (id, organization_id, actor_id, permission, project_id, created_at, created_by_actor_id)
        SELECT ${uuidv7()}, a.organization_id, a.id, 'project.assignments.complete', ${projectId}, ${scope.now}, ${scope.actorId}
          FROM actors a
         WHERE a.organization_id = ${scope.organizationId} AND a.kind = 'check'
           AND NOT EXISTS (SELECT 1 FROM actor_grants g
                            WHERE g.actor_id = a.id AND g.project_id = ${projectId}
                              AND g.permission = 'project.assignments.complete')
        ON CONFLICT (actor_id, project_id, permission) WHERE revoked_at IS NULL DO NOTHING`,
  );
}

/**
 * Runs `fn` in a savepoint bound to the System Actor, which reads every Case, then binds the Actor
 * bound before; a throw rolls it all back. For work on Cases the caller may not read.
 */
export async function asSystem<T>(
  tx: Tx,
  session: { organizationId: string },
  fn: (tx: Tx, system: { id: string; displayName: string }) => Promise<T>,
): Promise<T> {
  const system = await systemActorOf(tx, session.organizationId);
  if (!system) throw new Error("The organization has no system actor.");
  return asActor(tx, system.id, (inner) => fn(inner, system));
}

/** Runs `fn` in a savepoint bound to `actorId`, reading only what they may, then binds the Actor bound before. */
export function asActor<T>(tx: Tx, actorId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const name = settingNames.actorId;
  const bind = (id: string) => sql`SELECT set_config(${name}, ${id}, true)`;
  return tx.transaction(async (inner) => {
    const saved = await exactlyOne<{ id: string }>(
      inner,
      sql`SELECT current_setting(${name}) AS id`,
      "actor setting",
    );
    await inner.execute(bind(actorId));
    const out = await fn(inner);
    await inner.execute(bind(saved.id));
    return out;
  });
}

/**
 * Role grants in force, as a table `g` with the grant's `id`, `project_id` (null when
 * Organization-wide), and `created_at`, its Role's `role` name and `permissions`, and its Member's
 * `actor_id` and `member_status`: unrevoked ones, or with `at`, those made by then and not yet
 * revoked. Callers add the Member's status where they need it.
 */
export const grantsInForce = (at?: Date) =>
  sql`(SELECT rg.id, rg.project_id, rg.created_at, r.name AS role, r.permissions, m.actor_id, m.status AS member_status
         FROM role_grants rg
         JOIN roles r ON r.id = rg.role_id AND r.organization_id = rg.organization_id
         JOIN members m ON m.id = rg.member_id AND m.organization_id = rg.organization_id
        WHERE ${at ? sql`rg.created_at <= ${at} AND (rg.revoked_at IS NULL OR rg.revoked_at > ${at})` : sql`rg.revoked_at IS NULL`}) g`;

/** The unrevoked Role grants (see `grantsInForce`). */
export const activeGrants = grantsInForce();

/**
 * The active Members holding `permission` across the Organization or, with `projects`, in the
 * Projects it names (`= id`, `IN (...)`), by Actor id.
 */
export const holdersOf = async (
  tx: Tx,
  permission: PermissionName,
  projects?: SQL,
): Promise<string[]> =>
  (
    await rows<{ actor_id: string }>(
      tx,
      sql`SELECT DISTINCT g.actor_id FROM ${activeGrants} WHERE ${permission} = ANY(g.permissions)
           AND g.member_status = 'active' AND (g.project_id IS NULL ${projects ? sql`OR g.project_id ${projects}` : sql``})
           ORDER BY g.actor_id`,
    )
  ).map((r) => r.actor_id);

type RowAccess = "read" | "write" | "definitions";

const permissionFor = (projectId: string | null, access: RowAccess): PermissionName | null => {
  if (access === "read") return projectId === null ? null : "project.read";
  if (projectId === null) return "org.definitions.manage";
  return access === "definitions" ? "project.definitions.manage" : "project.write";
};

/** What a refusal says for a permission an administrator takes from a Role, where it says more. */
export const refusedFor: Partial<Record<PermissionName, string>> = {
  "project.export": "Your role does not let you export this list. Ask an administrator.",
};

export async function effectivePermissions(tx: Tx, actorId: string): Promise<EffectivePermissions> {
  // The Check Actor holds its permissions through actor grants (A), as an enabled App Actor holds
  // its Installation's (ADR 0014); an enabled External Participant completes Assignments in each
  // Project where an open one names them, and holds nothing else (2).
  const grants = await rows<{ project_id: string | null; permissions: string[] }>(
    tx,
    sql`SELECT g.project_id, g.permissions FROM ${activeGrants}
         WHERE g.actor_id = ${actorId} AND g.member_status = 'active'
        UNION ALL
        SELECT ag.project_id, ARRAY[ag.permission] FROM actor_grants ag JOIN actors a ON a.id = ag.actor_id
           AND (a.kind = 'check' OR (a.kind = 'app' AND a.disabled_at IS NULL))
         WHERE ag.actor_id = ${actorId} AND ag.revoked_at IS NULL
        UNION ALL
        SELECT DISTINCT s.project_id, ARRAY['project.assignments.complete'] FROM assignments s
          JOIN actors a ON a.id = s.assignee_actor_id AND a.kind = 'external_participant' AND a.disabled_at IS NULL
         WHERE s.assignee_actor_id = ${actorId} AND s.status = 'open'`,
  );
  const organization = new Set<PermissionName>();
  const byProject = new Map<string, Set<PermissionName>>();
  // Any Organization-wide grant shows every Project, as `visible_project_ids()` reads it.
  const seesAll = grants.some((g) => g.project_id === null);
  for (const g of grants) {
    const known = g.permissions.filter(isPermission);
    if (g.project_id === null) for (const p of known) organization.add(p);
    else {
      const set = byProject.get(g.project_id) ?? new Set<PermissionName>();
      for (const p of known) set.add(p);
      byProject.set(g.project_id, set);
    }
  }
  const project = (projectId: string): ReadonlySet<PermissionName> =>
    new Set([...organization, ...(byProject.get(projectId) ?? [])]);
  const require = (permission: PermissionName, projectId: string | null): void => {
    if (projectId === null) {
      if (!organization.has(permission)) throw notPermitted(refusedFor[permission]);
      return;
    }
    if (!seesAll && !byProject.has(projectId)) throw notFound("That project was not found.");
    if (!project(projectId).has(permission)) throw notPermitted(refusedFor[permission]);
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
    projects: () => Object.fromEntries([...byProject].map(([id, set]) => [id, [...set].sort()])),
  };
}

/**
 * Whether the Actor holds `permission` in the Project, or Organization-wide when `projectId` is
 * null, as `effectivePermissions` reads it; for checking someone other than the caller.
 */
export async function holds(
  tx: Tx,
  actorId: string,
  permission: PermissionName,
  projectId: string | null,
): Promise<boolean> {
  const permissions = await effectivePermissions(tx, actorId);
  return (projectId === null ? permissions.organization : permissions.project(projectId)).has(
    permission,
  );
}

/** Reading every Case of a Project, not only one's own (docs/tenancy-and-authorization.md). */
export const readAllCases = "project.cases.read_all" satisfies PermissionName;

/** The built-in Roles every Organization starts with (docs/tenancy-and-authorization.md, Roles). */
export const builtinRoles = {
  // Every permission there is: the list schemas owns.
  Admin: permissionNames,
  // Every Role that reads a Project exports its lists, until an administrator takes it away
  // (owner, 27 October; DECISIONS.md, Export lists as CSV is a permission of its own).
  Contributor: [
    "project.read",
    readAllCases,
    "project.write",
    "project.assignments.complete",
    "project.export",
  ],
  "Project admin": [
    "project.read",
    readAllCases,
    "project.write",
    "project.assignments.complete",
    "project.export",
    "project.manage",
  ],
  Viewer: ["project.read", readAllCases, "project.audit_package.generate", "project.export"],
} as const;

/**
 * The system Actor holds every named permission in its Organization, which the Admin Role holds, so
 * a check that looks for one by name, such as the engine's `project.route`, passes for it as the
 * service's own checks do.
 */
export const systemPermissions = (): EffectivePermissions => {
  const all: ReadonlySet<PermissionName> = new Set(builtinRoles.Admin);
  return {
    organization: all,
    project: () => all,
    require: () => {},
    requireOn: () => {},
    projectFilter: () => sql`true`,
    projects: () => ({}),
  };
};
