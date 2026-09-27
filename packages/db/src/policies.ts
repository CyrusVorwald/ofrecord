import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { type TableGrant, type TableName, tableGrants, tableNames } from "./grants.ts";
import * as schema from "./schema/index.ts";
import { type Session, settingNames } from "./session.ts";

/**
 * The row-level policies, grants, and standard triggers of each table, rendered from grants.ts.
 * A custom migration pastes `renderSql` for its new tables (`pnpm --filter @ofrecord/db render`),
 * and policies.test.ts asserts the database equals this rendering for every table, so the
 * migrations and this file cannot drift. Guards and other hand-written triggers are not rendered.
 */

export type Command = "select" | "insert" | "update" | "delete";

export interface PolicySpec {
  /** The row filter: SELECT, UPDATE, and DELETE. */
  using?: string;
  /** The new-row check: INSERT and UPDATE. */
  check?: string;
}

export type TablePolicies = Partial<Record<Command, PolicySpec>>;

const drizzleTables = new Map(
  Object.values(schema as Record<string, unknown>)
    .filter((v): v is PgTable => is(v, PgTable))
    .map((t) => [getTableConfig(t).name, getTableConfig(t)] as const),
);

/** The Drizzle definition of `table`. */
export function tableConfig(table: TableName): ReturnType<typeof getTableConfig> {
  const config = drizzleTables.get(table);
  if (!config) throw new Error(`${table} has no Drizzle definition`);
  return config;
}

export function hasUpdatedAt(table: TableName): boolean {
  return tableConfig(table).columns.some((c) => c.name === "updated_at");
}

/** The tables whose `file_id` references `files`; a File they name is visible with them. */
export const fileReferences: readonly TableName[] = [
  "document_versions",
  "renditions",
  "audit_packages",
];

const referencedFiles: string = fileReferences
  .map((table) => {
    const nullable = !tableConfig(table).columns.some((c) => c.name === "file_id" && c.notNull);
    return `id IN (SELECT file_id FROM ${table}${nullable ? " WHERE file_id IS NOT NULL" : ""})`;
  })
  .join(" OR ");

const HOME = "organization_id = session_organization_id()";
const WORKER = "app_is_worker()";
const ORGANIZATIONS = "organization_id = ANY((SELECT visible_organization_ids())::uuid[])";
const PROJECTS = "project_id = ANY((SELECT visible_project_ids())::uuid[])";
const NULLABLE_READ = `(project_id IS NULL AND ${ORGANIZATIONS}) OR ${PROJECTS}`;
const NULLABLE_WRITE = `(project_id IS NULL AND ${HOME}) OR ${PROJECTS}`;
const CREATOR = `${HOME} AND created_by_actor_id = app_actor_id()`;
/**
 * The row's Project is one where the session's Actor holds `permission` (migration 0012,
 * `permitted_project_ids`), evaluated once per statement as `visible_project_ids()` is.
 */
const permitted = (permission: string) =>
  `project_id = ANY((SELECT permitted_project_ids('${permission}'))::uuid[])`;
const OWNER = "owner_actor_id = app_actor_id()";
/**
 * Views, as Linear and GitHub keep them: an owner keeps private Views with read access alone; a
 * shared View is changed by its owner with `project.write`, or by anyone who manages the Project's
 * definitions, so a removed Member's shared Views can still be managed. A View is created by its
 * owner as they could then change it.
 */
const VIEW_CHANGE = `${PROJECTS} AND ((NOT is_shared AND ${OWNER}) OR (is_shared AND ((${OWNER} AND ${permitted("project.write")}) OR ${permitted("project.definitions.manage")})))`;
/** The worker, on a row past its expiry. */
const WORKER_EXPIRED = `${WORKER} AND expires_at < now()`;

/** A session setting, unset when empty (a pooled connection returns '' after a reset). */
const setting = (key: keyof Session) => `NULLIF(current_setting('${settingNames[key]}', true), '')`;

/** A row found by its token hash alone, before any Actor is bound. */
const byHash = (column: string, key: keyof Session) =>
  `(app_actor_id() IS NULL AND ${column} = ${setting(key)})`;

const read = (using: string): PolicySpec => ({ using });
const write = (check: string): PolicySpec => ({ check });
const both = (using: string, check = using): PolicySpec => ({ using, check });

/**
 * What each class reads and writes (docs/tenancy-and-authorization.md, the class table). A table
 * names its class in grants.ts; `policyExtras` holds a table's deviations from it.
 */
const classPolicies = {
  /** `organizations`: its own id, or the pre-session slug. */
  self: {
    select: read(`id = app_organization_id() OR slug = ${setting("organizationSlug")}`),
    insert: write("id = app_organization_id() AND system_actor_id = app_actor_id()"),
    update: both("id = session_organization_id()"),
  },
  /** `actors`: the raw Organization setting, because the session binding is derived from it. */
  actors: {
    select: read("organization_id = app_organization_id()"),
    insert: write(
      "organization_id = app_organization_id() AND (organization_id = session_organization_id() OR (id = app_actor_id() AND id = (SELECT system_actor_id FROM organizations WHERE id = app_organization_id())))",
    ),
    update: both(HOME),
  },
  /** Grant tables, sessions, and idempotency keys: the bound session Organization, never a set function. */
  settings: { select: read(HOME), insert: write(HOME), update: both(HOME) },
  organization: { select: read(ORGANIZATIONS), insert: write(HOME), update: both(HOME) },
  nullable_project: {
    select: read(NULLABLE_READ),
    insert: write(NULLABLE_WRITE),
    update: both(NULLABLE_READ, NULLABLE_WRITE),
  },
  project: { select: read(PROJECTS), insert: write(PROJECTS), update: both(PROJECTS) },
  /** Project-scoped, and shared or owned by the Actor; changed and deleted as `VIEW_CHANGE` says. */
  views: {
    select: read(`${PROJECTS} AND (is_shared OR ${OWNER})`),
    insert: write(`${OWNER} AND ${VIEW_CHANGE}`),
    update: both(VIEW_CHANGE),
    delete: read(VIEW_CHANGE),
  },
  /** Home Organization, and created by the Actor or referenced by a row the session sees. */
  files: {
    select: read(`${HOME} AND (created_by_actor_id = app_actor_id() OR ${referencedFiles})`),
    insert: write(HOME),
  },
  /** Organization or worker session; completed rows may be deleted. */
  jobs: {
    select: read(`${HOME} OR ${WORKER}`),
    insert: write(HOME),
    update: both(`${HOME} OR ${WORKER}`),
    delete: read(`completed_at IS NOT NULL AND (${HOME} OR ${WORKER})`),
  },
  /**
   * `pending_uploads`: its creator in its home Organization, inserting only into a visible Project
   * or none; the worker reads and deletes expired rows, confirmed or not, across Organizations.
   */
  creator_or_worker: {
    select: read(`(${CREATOR}) OR (${WORKER_EXPIRED})`),
    insert: write(`${CREATOR} AND (project_id IS NULL OR ${PROJECTS})`),
    update: both(CREATOR),
    delete: read(WORKER_EXPIRED),
  },
} satisfies Record<string, TablePolicies>;

export type PolicyClass = keyof typeof classPolicies;

/**
 * Tables whose policies deviate from their class; each entry replaces that command's policy. An
 * extra narrows its class's condition or adds branches for unbound or worker sessions only
 * (policies.test.ts holds the rule and its two exceptions).
 */
export const policyExtras: Partial<Record<TableName, TablePolicies>> = {
  members: {
    select: read(
      `${HOME} OR (app_actor_id() IS NULL AND organization_id = app_organization_id() AND idp_issuer = ${setting("idpIssuer")} AND idp_subject = ${setting("idpSubject")})`,
    ),
  },
  role_grants: {
    select: read(
      `${HOME} OR member_id IN (SELECT id FROM members WHERE actor_id = app_actor_id())`,
    ),
  },
  sessions: {
    select: read(`${HOME} OR ${byHash("token_hash", "sessionTokenHash")} OR (${WORKER_EXPIRED})`),
    delete: read(WORKER_EXPIRED),
  },
  idempotency_keys: {
    select: read(`${HOME} OR (${WORKER_EXPIRED})`),
    // The worker branch reads in the migrated order; reordering it to WORKER_EXPIRED would change
    // the deparsed policy and need a migration.
    delete: read(
      `(${HOME} AND (state = 'in_flight' OR expires_at < now())) OR (expires_at < now() AND ${WORKER})`,
    ),
  },
  audit_events: {
    insert: write(
      `${HOME} OR (app_actor_id() IS NULL AND organization_id = app_organization_id())`,
    ),
  },
  /** Read as the nullable-Project class; the worker reads events across Organizations. */
  events: {
    select: read(`${NULLABLE_READ} OR ${WORKER}`),
  },
  comments: {
    update: both(
      `author_actor_id = app_actor_id() AND (${NULLABLE_READ})`,
      `author_actor_id = app_actor_id() AND (${NULLABLE_WRITE})`,
    ),
  },
  /** An emailed link is redeemed by its hash; only the worker deletes, and only expired rows. */
  magic_links: {
    select: read(`${PROJECTS} OR ${byHash("token_hash", "magicLinkHash")} OR (${WORKER_EXPIRED})`),
    delete: read(WORKER_EXPIRED),
  },
};

/** The class of `table` as grants.ts names it, as rendered here. */
export function classPolicy(table: TableName): TablePolicies {
  return classPolicies[tableGrants[table].policy];
}

/** The commands a table carries a policy for: SELECT and INSERT always, UPDATE and DELETE as granted. */
export function policyCommands(table: TableName): Command[] {
  return [
    "select",
    "insert",
    ...(grantShape(table).appendOnly ? [] : (["update"] as const)),
    ...(tableGrants[table].delete ? (["delete"] as const) : []),
  ];
}

export function tablePolicies(table: TableName): TablePolicies {
  const base = classPolicy(table);
  const extras = policyExtras[table] ?? {};
  const out: TablePolicies = {};
  for (const command of policyCommands(table)) {
    const spec = extras[command] ?? base[command];
    if (!spec) throw new Error(`${table} has no ${command} policy`);
    out[command] = spec;
  }
  return out;
}

/** One CREATE POLICY per command, named `{table}_{command}`. */
export function renderPolicy(table: string, name: string, command: Command, spec: PolicySpec) {
  const using = spec.using ? ` USING (${spec.using})` : "";
  const check = spec.check ? ` WITH CHECK (${spec.check})` : "";
  return `CREATE POLICY "${name}" ON "${table}" FOR ${command.toUpperCase()}${using}${check};`;
}

export function renderPolicies(table: TableName): string[] {
  return Object.entries(tablePolicies(table)).map(([command, spec]) =>
    renderPolicy(table, `${table}_${command}`, command as Command, spec),
  );
}

export interface GrantShape {
  /** Table-level privileges of `ofrecord_app`. */
  table: string[];
  /** Columns `ofrecord_app` may update when UPDATE is column-limited. */
  updateColumns: string[];
  /** No column may be updated. */
  appendOnly: boolean;
  /** UPDATE is granted on the whole table. */
  updatesAll: boolean;
}

/** What `TableGrant.update` and `delete` grant; the one reading of `update`. */
export function grantShape(table: TableName): GrantShape {
  const g: TableGrant = tableGrants[table];
  const updatesAll = g.update === true;
  const updateColumns = Array.isArray(g.update) ? [...g.update] : [];
  return {
    table: ["SELECT", "INSERT", ...(updatesAll ? ["UPDATE"] : []), ...(g.delete ? ["DELETE"] : [])],
    updateColumns,
    appendOnly: !updatesAll && updateColumns.length === 0,
    updatesAll,
  };
}

/** Tables no row of which may be updated or deleted. */
export const appendOnlyTables = tableNames.filter(
  (t) => grantShape(t).appendOnly && !tableGrants[t].delete,
);

/** Append-only tables also carry the explicit REVOKE an auditor looks for. */
export function renderGrants(table: TableName): string[] {
  const shape = grantShape(table);
  const out = [`GRANT ${shape.table.join(", ")} ON "${table}" TO ofrecord_app;`];
  if (shape.updateColumns.length > 0) {
    out.push(`GRANT UPDATE (${shape.updateColumns.join(", ")}) ON "${table}" TO ofrecord_app;`);
  }
  if (appendOnlyTables.includes(table)) {
    out.push(`REVOKE UPDATE, DELETE ON "${table}" FROM ofrecord_app;`);
  }
  return out;
}

/**
 * The owner-scope trigger arguments: triples of the column naming the owner, the owner's table,
 * and the label its messages use. The first non-null owner column decides; all null passes.
 */
export const ownerScopes: Partial<
  Record<TableName, readonly (readonly [string, string, string])[]>
> = {
  records: [["object_id", "objects", "object"]],
  attributes: [
    ["object_id", "objects", "object"],
    ["process_id", "processes", "process"],
  ],
  process_versions: [["process_id", "processes", "process"]],
  form_versions: [["form_id", "forms", "form"]],
  policy_versions: [["policy_id", "policies", "policy"]],
  document_versions: [["document_id", "documents", "document"]],
  renditions: [["document_version_id", "document_versions", "version"]],
  cases: [["process_id", "processes", "process"]],
  case_history: [["case_id", "cases", "case"]],
  case_requirements: [["case_id", "cases", "case"]],
  assignments: [["case_id", "cases", "case"]],
  decisions: [["case_id", "cases", "case"]],
  evidence: [["case_id", "cases", "case"]],
  attribute_values: [
    ["record_id", "records", "record"],
    ["case_id", "cases", "case"],
  ],
  comments: [
    ["case_id", "cases", "case"],
    ["record_id", "records", "record"],
  ],
  notifications: [
    ["assignment_id", "assignments", "assignment"],
    ["case_id", "cases", "case"],
  ],
  magic_links: [["assignment_id", "assignments", "assignment"]],
  pending_uploads: [["document_id", "documents", "document"]],
  audit_packages: [["case_id", "cases", "case"]],
  events: [["case_id", "cases", "case"]],
};

/** Standard triggers: the owner scope when the table has an owner, `updated_at` when it has the column. */
export function renderTriggers(table: TableName): string[] {
  const out: string[] = [];
  const scopes = ownerScopes[table];
  if (scopes) {
    const args = scopes.flat().map((a) => `'${a}'`);
    out.push(
      `CREATE TRIGGER ${table}_owner_scope BEFORE INSERT OR UPDATE ON "${table}" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope(${args.join(", ")});`,
    );
  }
  if (hasUpdatedAt(table)) {
    out.push(
      `CREATE TRIGGER ${table}_set_updated_at BEFORE UPDATE ON "${table}" FOR EACH ROW EXECUTE FUNCTION set_updated_at();`,
    );
  }
  return out;
}

/** Everything a custom migration writes for a new table but its guards, one statement per line. */
export function renderSql(table: TableName): string {
  return [
    `ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`,
    `ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY;`,
    ...renderPolicies(table),
    ...renderGrants(table),
    ...renderTriggers(table),
  ]
    .map((s) => `${s}--> statement-breakpoint`)
    .join("\n");
}
