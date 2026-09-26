import { type SQL, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  archivedAt,
  createdAt,
  emptyObject,
  emptyTextArray,
  id,
  oneOf,
  timestamptz,
  updatedAt,
} from "./columns.ts";

export const actorKinds = [
  "member",
  "external_participant",
  "agent",
  "automation",
  "api_token",
  "system",
] as const;
export const memberStatuses = ["invited", "active", "removed"] as const;

export type Scoped = { organizationId: AnyPgColumn; id: AnyPgColumn };

/**
 * Every reference between rows is a composite key on the Organization axis, so a row can never
 * name another Organization's Actor, Record, File, or history entry: foreign-key checks bypass
 * row-level security, and a single-column key would accept an invisible parent.
 */
export const orgKey = (table: string, t: Scoped) =>
  unique(`${table}_organization_id_id_unique`).on(t.organizationId, t.id);

export const orgRef = (
  table: string,
  t: { organizationId: AnyPgColumn },
  column: AnyPgColumn,
  parent: () => Scoped,
  name: string,
) =>
  foreignKey({
    name: `${table}_${name}_fk`,
    columns: [t.organizationId, column],
    foreignColumns: [parent().organizationId, parent().id],
  });

/**
 * `created_by_actor_id` on organizations and actors, and `organizations.system_actor_id`, reference
 * actors through deferrable keys added in the custom migration, so an Organization and its system
 * Actor are created in one transaction. drizzle-orm 0.45 cannot express deferrable keys.
 */
export const organizations = pgTable(
  "organizations",
  {
    id: id(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default(emptyObject),
    /** The one `system` Actor; binds a session whose Actor is the System to this Organization. */
    systemActorId: uuid("system_actor_id").notNull(),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: uuid("created_by_actor_id").notNull(),
  },
  (t) => [unique("organizations_slug_unique").on(t.slug)],
);

export const actors = pgTable(
  "actors",
  {
    id: id(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    kind: text("kind", { enum: actorKinds }).notNull(),
    displayName: text("display_name").notNull(),
    disabledAt: timestamptz("disabled_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: uuid("created_by_actor_id").notNull(),
  },
  (t) => [
    orgKey("actors", t),
    check("actors_kind_check", oneOf(t.kind, actorKinds)),
    uniqueIndex("actors_one_system_per_organization")
      .on(t.organizationId)
      .where(sql`${t.kind} = 'system'`),
  ],
);

/** Every table but organizations carries these two. */
export const organizationId = () =>
  uuid("organization_id")
    .notNull()
    .references(() => organizations.id);
export const createdByActorId = () => uuid("created_by_actor_id").notNull();

export const createdBy = (
  table: string,
  t: { organizationId: AnyPgColumn; createdByActorId: AnyPgColumn },
) => orgRef(table, t, t.createdByActorId, () => actors, "created_by_actor_id");

export const actorRef = (
  table: string,
  t: { organizationId: AnyPgColumn },
  column: AnyPgColumn,
  name: string,
) => orgRef(table, t, column, () => actors, name);

export const projects = pgTable(
  "projects",
  {
    id: id(),
    organizationId: organizationId(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    nextCaseNumber: integer("next_case_number").notNull().default(1),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("projects", t),
    createdBy("projects", t),
    unique("projects_organization_id_slug_unique").on(t.organizationId, t.slug),
  ],
);

/** Composite key `(organization_id, project_id)` to projects; `project_id` may be nullable. */
export const projectScope = (
  table: string,
  t: { organizationId: AnyPgColumn; projectId: AnyPgColumn },
) =>
  foreignKey({
    name: `${table}_project_fk`,
    columns: [t.organizationId, t.projectId],
    foreignColumns: [projects.organizationId, projects.id],
  });

type Constrained = Scoped & { createdByActorId: AnyPgColumn; projectId?: AnyPgColumn };

/**
 * The constraint builders of one table, named by the conventions above: `{table}_{column}_fk`,
 * `{table}_{suffix}_check`, `{table}_{columns}_idx`, and `{table}_{columns}_unique`. `scoped()` is the
 * Organization key, the creator reference, and the Project key when the table has `project_id`.
 */
export function constraints<T extends Constrained>(table: string, t: T) {
  const names = (cols: AnyPgColumn[]) => cols.map((c) => c.name).join("_");
  const project = () => {
    const projectId = t.projectId;
    if (!projectId) throw new Error(`${table} has no project_id`);
    return projectScope(table, { organizationId: t.organizationId, projectId });
  };
  return {
    key: () => orgKey(table, t),
    createdBy: () => createdBy(table, t),
    project,
    /** Composite reference to `parent`; `target` names a parent column other than `id`. */
    ref: <P extends Scoped>(
      column: AnyPgColumn,
      parent: () => P,
      options: { name?: string; target?: (p: P) => AnyPgColumn } = {},
    ) =>
      foreignKey({
        name: `${table}_${options.name ?? column.name}_fk`,
        columns: [t.organizationId, column],
        foreignColumns: [
          parent().organizationId,
          options.target ? options.target(parent()) : parent().id,
        ],
      }),
    actor: (column: AnyPgColumn, name?: string) => actorRef(table, t, column, name ?? column.name),
    oneOf: (column: AnyPgColumn, values: readonly string[]) =>
      check(`${table}_${column.name}_check`, oneOf(column, values)),
    check: (suffix: string, expr: SQL) => check(`${table}_${suffix}_check`, expr),
    index: (...cols: [AnyPgColumn, ...AnyPgColumn[]]) =>
      index(`${table}_${names(cols)}_idx`).on(...cols),
    unique: (...cols: [AnyPgColumn, ...AnyPgColumn[]]) =>
      unique(`${table}_${names(cols)}_unique`).on(...cols),
    scoped: () => [orgKey(table, t), createdBy(table, t), ...(t.projectId ? [project()] : [])],
  };
}

export const members = pgTable(
  "members",
  {
    id: id(),
    organizationId: organizationId(),
    actorId: uuid("actor_id").notNull(),
    email: text("email").notNull(),
    idpIssuer: text("idp_issuer").notNull(),
    idpSubject: text("idp_subject").notNull(),
    status: text("status", { enum: memberStatuses }).notNull().default("invited"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("members", t),
    createdBy("members", t),
    actorRef("members", t, t.actorId, "actor_id"),
    check("members_status_check", oneOf(t.status, memberStatuses)),
    unique("members_actor_id_unique").on(t.actorId),
    unique("members_organization_id_idp_unique").on(t.organizationId, t.idpIssuer, t.idpSubject),
  ],
);

export const roles = pgTable(
  "roles",
  {
    id: id(),
    organizationId: organizationId(),
    name: text("name").notNull(),
    permissions: text("permissions").array().notNull().default(emptyTextArray),
    isBuiltin: boolean("is_builtin").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("roles", t),
    createdBy("roles", t),
    unique("roles_organization_id_name_unique").on(t.organizationId, t.name),
  ],
);

export const roleGrants = pgTable(
  "role_grants",
  {
    id: id(),
    /** The Organization granted in: the Member's own, or (Phase 2) an owned descendant. */
    organizationId: organizationId(),
    memberId: uuid("member_id").notNull(),
    roleId: uuid("role_id").notNull(),
    /** Null means Organization-wide. */
    projectId: uuid("project_id"),
    revokedAt: timestamptz("revoked_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("role_grants", t),
    createdBy("role_grants", t),
    orgRef("role_grants", t, t.memberId, (): Scoped => members, "member_id"),
    orgRef("role_grants", t, t.roleId, (): Scoped => roles, "role_id"),
    projectScope("role_grants", t),
    index("role_grants_member_id_idx").on(t.memberId).where(sql`${t.revokedAt} is null`),
    index("role_grants_role_id_idx").on(t.roleId),
  ],
);
