-- The application role updates only the columns the service writes (docs/data-model.md, "Grants for the application role"), rendered by `pnpm --filter @ofrecord/db render <table>`. Row-level security confines the rows; these grants confine what may change in them.
-- A table the service never updates becomes append-only and loses its update policy.
DROP POLICY "organizations_update" ON "organizations";--> statement-breakpoint
DROP POLICY "actors_update" ON "actors";--> statement-breakpoint
DROP POLICY "roles_update" ON "roles";--> statement-breakpoint
DROP POLICY "role_grants_update" ON "role_grants";--> statement-breakpoint
DROP POLICY "document_types_update" ON "document_types";--> statement-breakpoint
GRANT SELECT, INSERT ON "organizations" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "organizations" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "actors" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "actors" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "roles" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "roles" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "role_grants" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "role_grants" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "document_types" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "document_types" FROM ofrecord_app;--> statement-breakpoint

-- Every other table: UPDATE on the written columns only.
REVOKE UPDATE ON "projects" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "projects" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (next_case_number) ON "projects" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE ON "members" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "members" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (idp_issuer, idp_subject, status) ON "members" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE ON "objects" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "objects" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (name, plural_name) ON "objects" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE ON "attributes" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "attributes" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (name, is_required, is_unique, default_value, config, archived_at) ON "attributes" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE ON "records" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "records" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (updated_at) ON "records" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE ON "processes" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "processes" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (current_version_id) ON "processes" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE ON "cases" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "cases" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (process_version_id, version, final_state, ended_at) ON "cases" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE ON "case_requirements" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "case_requirements" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (kind, enforcement, status, awaiting_reconfirmation, origin, spec, opened_at, due_at, closed_by_history_id) ON "case_requirements" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE ON "assignments" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "assignments" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (assignee_role, barred_actor_ids, status, completed_by_history_id, closed_at) ON "assignments" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE ON "documents" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "documents" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (name, current_version_id, archived_at) ON "documents" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE ON "forms" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "forms" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (current_version_id) ON "forms" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE ON "policies" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "policies" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (current_version_id) ON "policies" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE ON "jobs" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "jobs" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (run_at, locked_at, locked_by, attempts, last_error, completed_at) ON "jobs" TO ofrecord_app;
