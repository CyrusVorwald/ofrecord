import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { type PolicyClass, type TableName, tableGrants } from "./grants.ts";
import * as schema from "./schema/index.ts";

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

const HOME = "organization_id = session_organization_id()";
const WORKER = "app_is_worker()";
const ORGANIZATIONS = "organization_id = ANY((SELECT visible_organization_ids())::uuid[])";
const PROJECTS = "project_id = ANY((SELECT visible_project_ids())::uuid[])";
const NULLABLE_READ = `(project_id IS NULL AND ${ORGANIZATIONS}) OR ${PROJECTS}`;
const NULLABLE_WRITE = `(project_id IS NULL AND ${HOME}) OR ${PROJECTS}`;
const CREATOR = `${HOME} AND created_by_actor_id = app_actor_id()`;
const ABANDONED = `${WORKER} AND expires_at < now()`;

const read = (using: string): PolicySpec => ({ using });
const write = (check: string): PolicySpec => ({ check });
const both = (using: string, check = using): PolicySpec => ({ using, check });

/** What each class reads and writes (docs/tenancy-and-authorization.md, the class table). */
const classPolicies: Record<PolicyClass, TablePolicies> = {
  self: {
    select: read(
      "id = app_organization_id() OR slug = NULLIF(current_setting('app.organization_slug', true), '')",
    ),
    insert: write("id = app_organization_id() AND system_actor_id = app_actor_id()"),
    update: both("id = session_organization_id()"),
  },
  actors: {
    select: read("organization_id = app_organization_id()"),
    insert: write(
      "organization_id = app_organization_id() AND (organization_id = session_organization_id() OR (id = app_actor_id() AND id = (SELECT system_actor_id FROM organizations WHERE id = app_organization_id())))",
    ),
    update: both(HOME),
  },
  settings: { select: read(HOME), insert: write(HOME), update: both(HOME) },
  organization: { select: read(ORGANIZATIONS), insert: write(HOME), update: both(HOME) },
  organization_or_worker: {
    select: read(`${ORGANIZATIONS} OR ${WORKER}`),
    insert: write(HOME),
    update: both(HOME),
  },
  nullable_project: {
    select: read(NULLABLE_READ),
    insert: write(NULLABLE_WRITE),
    update: both(NULLABLE_READ, NULLABLE_WRITE),
  },
  project: { select: read(PROJECTS), insert: write(PROJECTS), update: both(PROJECTS) },
  project_or_link: {
    select: read(
      `${PROJECTS} OR (app_actor_id() IS NULL AND token_hash = NULLIF(current_setting('app.magic_link_hash', true), '')) OR (${WORKER} AND expires_at < now())`,
    ),
    insert: write(PROJECTS),
    update: both(PROJECTS),
    delete: read(`${WORKER} AND expires_at < now()`),
  },
  views: {
    select: read(`${PROJECTS} AND (is_shared OR owner_actor_id = app_actor_id())`),
    insert: write(`${PROJECTS} AND owner_actor_id = app_actor_id()`),
    update: both(`${PROJECTS} AND owner_actor_id = app_actor_id()`),
  },
  files: {
    select: read(
      `${HOME} AND (created_by_actor_id = app_actor_id() OR id IN (SELECT file_id FROM document_versions) OR id IN (SELECT file_id FROM renditions WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM audit_packages WHERE file_id IS NOT NULL))`,
    ),
    insert: write(HOME),
  },
  jobs: {
    select: read(`${HOME} OR ${WORKER}`),
    insert: write(HOME),
    update: both(`${HOME} OR ${WORKER}`),
    delete: read(`completed_at IS NOT NULL AND (${HOME} OR ${WORKER})`),
  },
  creator_or_worker: {
    select: read(`(${CREATOR}) OR (${ABANDONED})`),
    insert: write(`${CREATOR} AND (project_id IS NULL OR ${PROJECTS})`),
    update: both(CREATOR),
    delete: read(ABANDONED),
  },
};

/** Tables whose policies deviate from their class; each entry replaces that command's policy. */
export const policyExtras: Partial<Record<TableName, TablePolicies>> = {
  members: {
    select: read(
      `${HOME} OR (app_actor_id() IS NULL AND organization_id = app_organization_id() AND idp_issuer = NULLIF(current_setting('app.idp_issuer', true), '') AND idp_subject = NULLIF(current_setting('app.idp_subject', true), ''))`,
    ),
  },
  role_grants: {
    select: read(
      `${HOME} OR member_id IN (SELECT id FROM members WHERE actor_id = app_actor_id())`,
    ),
  },
  sessions: {
    select: read(
      `${HOME} OR (app_actor_id() IS NULL AND token_hash = NULLIF(current_setting('app.session_token_hash', true), '')) OR (${WORKER} AND expires_at < now())`,
    ),
    delete: read(`${WORKER} AND expires_at < now()`),
  },
  idempotency_keys: {
    select: read(`${HOME} OR (${WORKER} AND expires_at < now())`),
    delete: read(
      `(${HOME} AND (state = 'in_flight' OR expires_at < now())) OR (expires_at < now() AND ${WORKER})`,
    ),
  },
  audit_events: {
    insert: write(
      `${HOME} OR (app_actor_id() IS NULL AND organization_id = app_organization_id())`,
    ),
  },
  comments: {
    update: both(
      `author_actor_id = app_actor_id() AND (${NULLABLE_READ})`,
      `author_actor_id = app_actor_id() AND (${NULLABLE_WRITE})`,
    ),
  },
};

/** The commands a table carries a policy for: SELECT and INSERT always, UPDATE and DELETE as granted. */
export function policyCommands(table: TableName): Command[] {
  const g = tableGrants[table];
  return [
    "select",
    "insert",
    ...(g.update !== false ? (["update"] as const) : []),
    ...(g.delete ? (["delete"] as const) : []),
  ];
}

export function tablePolicies(table: TableName): TablePolicies {
  const base = classPolicies[tableGrants[table].policy];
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
}

export function grantShape(table: TableName): GrantShape {
  const g = tableGrants[table];
  return {
    table: [
      "SELECT",
      "INSERT",
      ...(g.update === true ? ["UPDATE"] : []),
      ...(g.delete ? ["DELETE"] : []),
    ],
    updateColumns: Array.isArray(g.update) ? [...g.update] : [],
  };
}

/** Append-only tables also carry the explicit REVOKE an auditor looks for. */
export function renderGrants(table: TableName): string[] {
  const shape = grantShape(table);
  const out = [`GRANT ${shape.table.join(", ")} ON "${table}" TO ofrecord_app;`];
  if (shape.updateColumns.length > 0) {
    out.push(`GRANT UPDATE (${shape.updateColumns.join(", ")}) ON "${table}" TO ofrecord_app;`);
  }
  if (tableGrants[table].update === false && !tableGrants[table].delete) {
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
};

const drizzleTables = new Map(
  Object.values(schema as Record<string, unknown>)
    .filter((v): v is PgTable => is(v, PgTable))
    .map((t) => [getTableConfig(t).name, getTableConfig(t)] as const),
);

export function hasUpdatedAt(table: TableName): boolean {
  const config = drizzleTables.get(table);
  if (!config) throw new Error(`${table} has no Drizzle definition`);
  return config.columns.some((c) => c.name === "updated_at");
}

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
