import type { PolicyClass } from "./policies.ts";

/**
 * What `ofrecord_app` may do to each table (docs/data-model.md, "Grants for the application role")
 * and which row-level policy class each table carries; policies.ts states each class's SQL and
 * renders both into the statements a custom migration pastes
 * (`pnpm --filter @ofrecord/db render <table>...`). policies.test.ts asserts the database equals
 * that rendering for every table.
 */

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
    update: ["status", "failure_reason", "source_changed_at", "ready_at"],
    delete: false,
  },
  renditions: { policy: "nullable_project", update: false, delete: false },
  files: { policy: "files", update: false, delete: false },
  pending_uploads: { policy: "creator_or_worker", update: ["confirmed_at"], delete: true },
  forms: { policy: "nullable_project", update: true, delete: false },
  form_versions: { policy: "nullable_project", update: false, delete: false },
  form_responses: { policy: "project", update: false, delete: false },
  evidence: { policy: "project", update: false, delete: false },
  policies: { policy: "nullable_project", update: true, delete: false },
  policy_versions: { policy: "nullable_project", update: false, delete: false },
  case_history: { policy: "project", update: false, delete: false },
  decisions: { policy: "project", update: ["superseded_by_history_id"], delete: false },
  audit_packages: {
    policy: "project",
    update: [
      "status",
      "failure_reason",
      "file_id",
      "package_hash",
      "manifest_hash",
      "generator_version",
      "generated_at",
    ],
    delete: false,
  },
  comments: { policy: "nullable_project", update: ["deleted_at"], delete: false },
  views: {
    policy: "views",
    update: ["name", "process_id", "definition", "definition_schema_version", "is_shared"],
    delete: true,
  },
  magic_links: { policy: "project", update: ["used_at", "revoked_at"], delete: true },
  notifications: {
    policy: "nullable_project",
    update: ["sent_at", "dropped_at", "drop_reason", "provider_message_id"],
    delete: false,
  },
  sessions: { policy: "settings", update: ["last_seen_at", "revoked_at"], delete: true },
  audit_events: { policy: "organization", update: false, delete: false },
  events: { policy: "nullable_project", update: false, delete: false },
  jobs: { policy: "jobs", update: true, delete: true },
  idempotency_keys: {
    policy: "settings",
    update: ["state", "status", "response"],
    delete: true,
  },
} as const satisfies Record<string, TableGrant>;

export type TableName = keyof typeof tableGrants;
export const tableNames = Object.keys(tableGrants) as TableName[];
