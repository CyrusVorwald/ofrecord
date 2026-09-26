/**
 * What `ofrecord_app` may do to each table (docs/data-model.md, "Grants for the application role")
 * and which row-level policy shape each table carries (docs/tenancy-and-authorization.md). The
 * custom migration is written from this file and the schema suite asserts the database matches it.
 */

export type PolicyClass =
  /** `organizations`: its own id, or the pre-session slug. */
  | "self"
  /** `actors`: the raw Organization setting, because the session binding is derived from it. */
  | "actors"
  /**
   * Grant tables, sessions, and idempotency keys: keyed on the bound session Organization, never on
   * a set function. The select policies of `sessions` and `idempotency_keys` also have a branch for
   * the token hash before a session is bound (sessions) or for the worker on expired rows (both).
   */
  | "settings"
  /** `organization_id = ANY(visible_organization_ids())`. */
  | "organization"
  /** As `organization`, or a worker session, which reads across Organizations. */
  | "organization_or_worker"
  /** Organization branch when `project_id` is null, otherwise `project_id = ANY(visible_project_ids())`. */
  | "nullable_project"
  /** `project_id = ANY(visible_project_ids())`. */
  | "project"
  /**
   * `magic_links`: as `project`, or its own hash before any Actor is bound, or the worker on an
   * expired row. Only the worker deletes, and only expired rows.
   */
  | "project_or_link"
  /** Project-scoped, and shared or owned by the Actor. */
  | "views"
  /** Home Organization, and created by the Actor or referenced by a visible Version. */
  | "files"
  /** Organization or worker session; completed rows may be deleted. */
  | "jobs";

export interface TableGrant {
  policy: PolicyClass;
  /** `false`: append-only. A list: column-level UPDATE on those columns only. */
  update: boolean | readonly string[];
  delete: boolean;
}

export const tableGrants = {
  organizations: { policy: "self", update: true, delete: false },
  projects: { policy: "settings", update: true, delete: false },
  actors: { policy: "actors", update: true, delete: false },
  members: { policy: "settings", update: true, delete: false },
  roles: { policy: "organization", update: true, delete: false },
  role_grants: { policy: "settings", update: true, delete: false },
  objects: { policy: "nullable_project", update: true, delete: false },
  attributes: { policy: "nullable_project", update: true, delete: false },
  records: { policy: "nullable_project", update: true, delete: false },
  attribute_values: { policy: "nullable_project", update: ["active_until"], delete: false },
  processes: { policy: "project", update: true, delete: false },
  process_versions: { policy: "project", update: false, delete: false },
  cases: { policy: "project", update: true, delete: false },
  case_requirements: { policy: "project", update: true, delete: false },
  assignments: { policy: "project", update: true, delete: false },
  document_types: { policy: "organization", update: true, delete: false },
  documents: { policy: "nullable_project", update: true, delete: false },
  document_versions: {
    policy: "nullable_project",
    update: ["status", "failure_reason"],
    delete: false,
  },
  renditions: { policy: "nullable_project", update: false, delete: false },
  files: { policy: "files", update: false, delete: false },
  forms: { policy: "nullable_project", update: true, delete: false },
  form_versions: { policy: "nullable_project", update: false, delete: false },
  form_responses: { policy: "project", update: false, delete: false },
  evidence: { policy: "project", update: false, delete: false },
  policies: { policy: "nullable_project", update: true, delete: false },
  policy_versions: { policy: "nullable_project", update: false, delete: false },
  case_history: { policy: "project", update: false, delete: false },
  decisions: { policy: "project", update: ["superseded_by_history_id"], delete: false },
  comments: { policy: "nullable_project", update: ["deleted_at"], delete: false },
  views: { policy: "views", update: true, delete: false },
  magic_links: { policy: "project_or_link", update: ["used_at", "revoked_at"], delete: true },
  notifications: {
    policy: "nullable_project",
    update: ["sent_at", "dropped_at", "drop_reason", "provider_message_id"],
    delete: false,
  },
  sessions: { policy: "settings", update: ["last_seen_at", "revoked_at"], delete: true },
  audit_events: { policy: "organization", update: false, delete: false },
  events: { policy: "organization_or_worker", update: false, delete: false },
  jobs: { policy: "jobs", update: true, delete: true },
  idempotency_keys: {
    policy: "settings",
    update: ["state", "status", "response"],
    delete: true,
  },
} as const satisfies Record<string, TableGrant>;

export type TableName = keyof typeof tableGrants;
export const tableNames = Object.keys(tableGrants) as TableName[];

export const appendOnlyTables = tableNames.filter((t) => tableGrants[t].update === false);

/**
 * Which set functions a policy of each class calls; the EXPLAIN test expects each as an InitPlan.
 * `session_organization_id()` is scalar and cheap; only the set functions are listed.
 */
export const policyFunctions: Record<PolicyClass, readonly string[]> = {
  self: [],
  actors: [],
  settings: [],
  organization: ["visible_organization_ids"],
  organization_or_worker: ["visible_organization_ids"],
  nullable_project: ["visible_organization_ids", "visible_project_ids"],
  project: ["visible_project_ids"],
  project_or_link: ["visible_project_ids"],
  views: ["visible_project_ids"],
  files: [],
  jobs: [],
};
