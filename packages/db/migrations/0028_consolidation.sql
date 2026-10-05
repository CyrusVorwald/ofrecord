ALTER TABLE "audit_packages" DROP CONSTRAINT "audit_packages_generated_by_actor_id_fk";
--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT "sessions_member_id_fk";
--> statement-breakpoint
ALTER TABLE "form_responses" DROP CONSTRAINT "form_responses_submitted_by_actor_id_fk";
--> statement-breakpoint
ALTER TABLE "form_versions" DROP CONSTRAINT "form_versions_saved_by_actor_id_fk";
--> statement-breakpoint
ALTER TABLE "policy_versions" DROP CONSTRAINT "policy_versions_saved_by_actor_id_fk";
--> statement-breakpoint
ALTER TABLE "process_versions" DROP CONSTRAINT "process_versions_saved_by_actor_id_fk";
--> statement-breakpoint
DROP INDEX "decisions_history_id_idx";--> statement-breakpoint
DROP INDEX "case_history_actor_id_idx";--> statement-breakpoint
DROP INDEX "events_organization_id_id_idx";--> statement-breakpoint
DROP INDEX "process_versions_process_id_idx";--> statement-breakpoint
ALTER TABLE "audit_packages" DROP COLUMN "generated_by_actor_id";--> statement-breakpoint
ALTER TABLE "audit_packages" DROP COLUMN "job_id";--> statement-breakpoint
ALTER TABLE "case_history" DROP COLUMN "decision_id";--> statement-breakpoint
ALTER TABLE "sessions" DROP COLUMN "member_id";--> statement-breakpoint
ALTER TABLE "sessions" DROP COLUMN "channel";--> statement-breakpoint
ALTER TABLE "document_types" DROP COLUMN "updated_at";--> statement-breakpoint
ALTER TABLE "form_responses" DROP COLUMN "submitted_by_actor_id";--> statement-breakpoint
ALTER TABLE "form_versions" DROP COLUMN "saved_by_actor_id";--> statement-breakpoint
ALTER TABLE "policy_versions" DROP COLUMN "saved_by_actor_id";--> statement-breakpoint
ALTER TABLE "process_versions" DROP COLUMN "saved_by_actor_id";--> statement-breakpoint
ALTER TABLE "actors" DROP COLUMN "updated_at";--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN "settings";--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN "archived_at";--> statement-breakpoint
ALTER TABLE "organizations" DROP COLUMN "updated_at";--> statement-breakpoint
ALTER TABLE "roles" DROP COLUMN "updated_at";--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_history_id_unique" UNIQUE("history_id");--> statement-breakpoint
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_effective_range_check" CHECK ("policy_versions"."effective_until" is null or "policy_versions"."effective_until" > "policy_versions"."effective_from");--> statement-breakpoint-- Tables the application role never updates keep no updated_at, so they keep no trigger for it.
DROP TRIGGER "organizations_set_updated_at" ON "organizations";--> statement-breakpoint
DROP TRIGGER "actors_set_updated_at" ON "actors";--> statement-breakpoint
DROP TRIGGER "roles_set_updated_at" ON "roles";--> statement-breakpoint
DROP TRIGGER "document_types_set_updated_at" ON "document_types";--> statement-breakpoint

-- One guard freezes every column of a column-restricted row but those its trigger lists, against
-- every role, the owner included; each list is the application role's column grant, and an empty
-- list freezes the whole row. Each table's own guard then holds only the transitions of the
-- columns that may change.
CREATE FUNCTION guard_frozen_columns() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE
  -- With no arguments TG_ARGV is null, which would hide every change.
  granted text[] := COALESCE(TG_ARGV, '{}');
BEGIN
  IF (to_jsonb(NEW) - granted) IS DISTINCT FROM (to_jsonb(OLD) - granted) THEN
    IF TG_NARGS = 0 THEN
      RAISE EXCEPTION 'A row of % cannot change.', TG_TABLE_NAME USING ERRCODE = 'check_violation';
    END IF;
    RAISE EXCEPTION 'Only % can change on a row of %.', array_to_string(TG_ARGV, ', '), TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
DROP TRIGGER "jobs_guard_update" ON "jobs";--> statement-breakpoint
DROP FUNCTION jobs_guard_update();--> statement-breakpoint
CREATE TRIGGER "decisions_frozen_columns" BEFORE UPDATE ON "decisions" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('superseded_by_history_id');--> statement-breakpoint
CREATE TRIGGER "attribute_values_frozen_columns" BEFORE UPDATE ON "attribute_values" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('active_until', 'enforced_unique');--> statement-breakpoint
CREATE TRIGGER "comments_frozen_columns" BEFORE UPDATE ON "comments" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('deleted_at', 'deleted_by_actor_id');--> statement-breakpoint
CREATE TRIGGER "comment_versions_frozen_columns" BEFORE UPDATE ON "comment_versions" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns();--> statement-breakpoint
CREATE TRIGGER "document_versions_frozen_columns" BEFORE UPDATE ON "document_versions" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('status', 'failure_reason', 'source_changed_at', 'ready_at');--> statement-breakpoint
CREATE TRIGGER "pending_uploads_frozen_columns" BEFORE UPDATE ON "pending_uploads" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('confirmed_at');--> statement-breakpoint
CREATE TRIGGER "audit_packages_frozen_columns" BEFORE UPDATE ON "audit_packages" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('status', 'failure_reason', 'file_id', 'package_hash', 'manifest_hash', 'generator_version', 'generated_at');--> statement-breakpoint
CREATE TRIGGER "idempotency_keys_frozen_columns" BEFORE UPDATE ON "idempotency_keys" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('state', 'status', 'response');--> statement-breakpoint
CREATE TRIGGER "jobs_frozen_columns" BEFORE UPDATE ON "jobs" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('run_at', 'locked_at', 'locked_by', 'attempts', 'last_error', 'completed_at');--> statement-breakpoint
CREATE OR REPLACE FUNCTION idempotency_keys_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF OLD.state <> 'in_flight' OR NEW.state <> 'completed' THEN
    RAISE EXCEPTION 'A stored response is completed once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION attribute_values_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF NEW.enforced_unique IS DISTINCT FROM OLD.enforced_unique THEN
    -- Only the uniqueness trigger on attributes reaches here; the application role has no grant on this column.
    IF NEW.active_until IS DISTINCT FROM OLD.active_until THEN
      RAISE EXCEPTION 'A value cannot be changed. Set a new value instead.' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.active_until IS NOT NULL THEN
    RAISE EXCEPTION 'A value that has been closed cannot change.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.active_until IS NULL THEN
    RAISE EXCEPTION 'A value can only be closed once.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.active_until < NEW.active_from THEN
    RAISE EXCEPTION 'A value cannot close before it started.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION decisions_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF OLD.superseded_by_history_id IS NOT NULL OR NEW.superseded_by_history_id IS NULL THEN
    RAISE EXCEPTION 'A decision cannot be changed. It can be superseded once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION document_versions_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF NEW.ready_at IS DISTINCT FROM OLD.ready_at
     AND (OLD.ready_at IS NOT NULL OR NEW.ready_at IS NULL OR OLD.status <> 'processed' OR NEW.status <> 'ready') THEN
    RAISE EXCEPTION 'A version is ready once.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.source_changed_at IS DISTINCT FROM OLD.source_changed_at THEN
    IF OLD.source_changed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A change at the source is recorded once.' USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW.status, NEW.failure_reason) IS NOT DISTINCT FROM (OLD.status, OLD.failure_reason) THEN
      RETURN NEW;
    END IF;
  END IF;
  IF NOT (
       (OLD.status = 'received' AND NEW.status IN ('processed', 'failed'))
    OR (OLD.status = 'processed' AND NEW.status IN ('ready', 'failed'))
  ) THEN
    RAISE EXCEPTION 'Status can only move forward.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION comments_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF OLD.deleted_at IS NOT NULL OR NEW.deleted_at IS NULL OR NEW.deleted_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'A comment cannot be edited. It can be deleted once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION pending_uploads_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF OLD.confirmed_at IS NOT NULL OR NEW.confirmed_at IS NULL THEN
    RAISE EXCEPTION 'An upload is confirmed once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_packages_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF OLD.status <> 'queued' THEN
    RAISE EXCEPTION 'A finished audit package cannot be changed.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status NOT IN ('ready', 'failed') THEN
    RAISE EXCEPTION 'An audit package is finished once, as ready or failed.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint

-- The home Organization is read once per statement, as the set functions are.
DROP POLICY "projects_select" ON "projects";--> statement-breakpoint
CREATE POLICY "projects_select" ON "projects" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY "projects_insert" ON "projects";--> statement-breakpoint
CREATE POLICY "projects_insert" ON "projects" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY "projects_update" ON "projects";--> statement-breakpoint
CREATE POLICY "projects_update" ON "projects" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY "actors_insert" ON "actors";--> statement-breakpoint
CREATE POLICY "actors_insert" ON "actors" FOR INSERT WITH CHECK (organization_id = app_organization_id() AND (organization_id = (SELECT session_organization_id()) OR (id = app_actor_id() AND id = (SELECT system_actor_id FROM organizations WHERE id = app_organization_id()))));--> statement-breakpoint
DROP POLICY "members_select" ON "members";--> statement-breakpoint
CREATE POLICY "members_select" ON "members" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR (app_actor_id() IS NULL AND organization_id = app_organization_id() AND idp_issuer = NULLIF(current_setting('app.idp_issuer', true), '') AND idp_subject = NULLIF(current_setting('app.idp_subject', true), '')));--> statement-breakpoint
DROP POLICY "members_insert" ON "members";--> statement-breakpoint
CREATE POLICY "members_insert" ON "members" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY "members_update" ON "members";--> statement-breakpoint
CREATE POLICY "members_update" ON "members" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY "roles_insert" ON "roles";--> statement-breakpoint
CREATE POLICY "roles_insert" ON "roles" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY "role_grants_select" ON "role_grants";--> statement-breakpoint
CREATE POLICY "role_grants_select" ON "role_grants" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR member_id IN (SELECT id FROM members WHERE actor_id = app_actor_id()));--> statement-breakpoint
DROP POLICY "role_grants_insert" ON "role_grants";--> statement-breakpoint
CREATE POLICY "role_grants_insert" ON "role_grants" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY "role_grants_update" ON "role_grants";--> statement-breakpoint
CREATE POLICY "role_grants_update" ON "role_grants" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY "objects_insert" ON "objects";--> statement-breakpoint
CREATE POLICY "objects_insert" ON "objects" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "objects_update" ON "objects";--> statement-breakpoint
CREATE POLICY "objects_update" ON "objects" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "attributes_insert" ON "attributes";--> statement-breakpoint
CREATE POLICY "attributes_insert" ON "attributes" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "attributes_update" ON "attributes";--> statement-breakpoint
CREATE POLICY "attributes_update" ON "attributes" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "records_insert" ON "records";--> statement-breakpoint
CREATE POLICY "records_insert" ON "records" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "records_update" ON "records";--> statement-breakpoint
CREATE POLICY "records_update" ON "records" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "attribute_values_insert" ON "attribute_values";--> statement-breakpoint
CREATE POLICY "attribute_values_insert" ON "attribute_values" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "attribute_values_update" ON "attribute_values";--> statement-breakpoint
CREATE POLICY "attribute_values_update" ON "attribute_values" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "case_participants_select" ON "case_participants";--> statement-breakpoint
CREATE POLICY "case_participants_select" ON "case_participants" FOR SELECT USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "case_participants_insert" ON "case_participants";--> statement-breakpoint
CREATE POLICY "case_participants_insert" ON "case_participants" FOR INSERT WITH CHECK (pg_trigger_depth() > 0 AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "document_types_insert" ON "document_types";--> statement-breakpoint
CREATE POLICY "document_types_insert" ON "document_types" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY "documents_insert" ON "documents";--> statement-breakpoint
CREATE POLICY "documents_insert" ON "documents" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "documents_update" ON "documents";--> statement-breakpoint
CREATE POLICY "documents_update" ON "documents" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "document_versions_insert" ON "document_versions";--> statement-breakpoint
CREATE POLICY "document_versions_insert" ON "document_versions" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "document_versions_update" ON "document_versions";--> statement-breakpoint
CREATE POLICY "document_versions_update" ON "document_versions" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "renditions_insert" ON "renditions";--> statement-breakpoint
CREATE POLICY "renditions_insert" ON "renditions" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "files_select" ON "files";--> statement-breakpoint
CREATE POLICY "files_select" ON "files" FOR SELECT USING (organization_id = (SELECT session_organization_id()) AND (created_by_actor_id = app_actor_id() OR id IN (SELECT file_id FROM document_versions) OR id IN (SELECT file_id FROM renditions WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM audit_packages WHERE file_id IS NOT NULL)));--> statement-breakpoint
DROP POLICY "files_insert" ON "files";--> statement-breakpoint
CREATE POLICY "files_insert" ON "files" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY "pending_uploads_select" ON "pending_uploads";--> statement-breakpoint
CREATE POLICY "pending_uploads_select" ON "pending_uploads" FOR SELECT USING ((organization_id = (SELECT session_organization_id()) AND created_by_actor_id = app_actor_id()) OR (app_is_worker() AND expires_at < now()));--> statement-breakpoint
DROP POLICY "pending_uploads_insert" ON "pending_uploads";--> statement-breakpoint
CREATE POLICY "pending_uploads_insert" ON "pending_uploads" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()) AND created_by_actor_id = app_actor_id() AND (project_id IS NULL OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
DROP POLICY "pending_uploads_update" ON "pending_uploads";--> statement-breakpoint
CREATE POLICY "pending_uploads_update" ON "pending_uploads" FOR UPDATE USING (organization_id = (SELECT session_organization_id()) AND created_by_actor_id = app_actor_id()) WITH CHECK (organization_id = (SELECT session_organization_id()) AND created_by_actor_id = app_actor_id());--> statement-breakpoint
DROP POLICY "forms_insert" ON "forms";--> statement-breakpoint
CREATE POLICY "forms_insert" ON "forms" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "forms_update" ON "forms";--> statement-breakpoint
CREATE POLICY "forms_update" ON "forms" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "form_versions_insert" ON "form_versions";--> statement-breakpoint
CREATE POLICY "form_versions_insert" ON "form_versions" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "policies_insert" ON "policies";--> statement-breakpoint
CREATE POLICY "policies_insert" ON "policies" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "policies_update" ON "policies";--> statement-breakpoint
CREATE POLICY "policies_update" ON "policies" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "policy_versions_insert" ON "policy_versions";--> statement-breakpoint
CREATE POLICY "policy_versions_insert" ON "policy_versions" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "comments_insert" ON "comments";--> statement-breakpoint
CREATE POLICY "comments_insert" ON "comments" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "comments_update" ON "comments";--> statement-breakpoint
CREATE POLICY "comments_update" ON "comments" FOR UPDATE USING ((author_actor_id = app_actor_id() OR project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) AND ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK ((author_actor_id = app_actor_id() OR project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) AND deleted_by_actor_id = app_actor_id() AND ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
DROP POLICY "comment_versions_insert" ON "comment_versions";--> statement-breakpoint
CREATE POLICY "comment_versions_insert" ON "comment_versions" FOR INSERT WITH CHECK (created_by_actor_id = app_actor_id() AND comment_id IN (SELECT c.id FROM comments c WHERE c.author_actor_id = app_actor_id() AND c.deleted_at IS NULL AND c.case_id IS NOT DISTINCT FROM comment_versions.case_id AND c.record_id IS NOT DISTINCT FROM comment_versions.record_id) AND ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
DROP POLICY "case_reads_select" ON "case_reads";--> statement-breakpoint
CREATE POLICY "case_reads_select" ON "case_reads" FOR SELECT USING ((actor_id = app_actor_id() AND (organization_id = (SELECT session_organization_id()))) OR (app_actor_id() = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
DROP POLICY "case_reads_insert" ON "case_reads";--> statement-breakpoint
CREATE POLICY "case_reads_insert" ON "case_reads" FOR INSERT WITH CHECK (actor_id = app_actor_id() AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "case_reads_update" ON "case_reads";--> statement-breakpoint
CREATE POLICY "case_reads_update" ON "case_reads" FOR UPDATE USING (actor_id = app_actor_id() AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = app_actor_id() AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "notifications_insert" ON "notifications";--> statement-breakpoint
CREATE POLICY "notifications_insert" ON "notifications" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "notifications_update" ON "notifications";--> statement-breakpoint
CREATE POLICY "notifications_update" ON "notifications" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "sessions_select" ON "sessions";--> statement-breakpoint
CREATE POLICY "sessions_select" ON "sessions" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR (app_actor_id() IS NULL AND token_hash = NULLIF(current_setting('app.session_token_hash', true), '')) OR (app_is_worker() AND expires_at < now()));--> statement-breakpoint
DROP POLICY "sessions_insert" ON "sessions";--> statement-breakpoint
CREATE POLICY "sessions_insert" ON "sessions" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY "sessions_update" ON "sessions";--> statement-breakpoint
CREATE POLICY "sessions_update" ON "sessions" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY "audit_events_insert" ON "audit_events";--> statement-breakpoint
CREATE POLICY "audit_events_insert" ON "audit_events" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()) OR (app_actor_id() IS NULL AND organization_id = app_organization_id()));--> statement-breakpoint
DROP POLICY "events_insert" ON "events";--> statement-breakpoint
CREATE POLICY "events_insert" ON "events" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
DROP POLICY "jobs_select" ON "jobs";--> statement-breakpoint
CREATE POLICY "jobs_select" ON "jobs" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR app_is_worker());--> statement-breakpoint
DROP POLICY "jobs_insert" ON "jobs";--> statement-breakpoint
CREATE POLICY "jobs_insert" ON "jobs" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY "jobs_update" ON "jobs";--> statement-breakpoint
CREATE POLICY "jobs_update" ON "jobs" FOR UPDATE USING (organization_id = (SELECT session_organization_id()) OR app_is_worker()) WITH CHECK (organization_id = (SELECT session_organization_id()) OR app_is_worker());--> statement-breakpoint
DROP POLICY "jobs_delete" ON "jobs";--> statement-breakpoint
CREATE POLICY "jobs_delete" ON "jobs" FOR DELETE USING (completed_at IS NOT NULL AND (organization_id = (SELECT session_organization_id()) OR app_is_worker()));--> statement-breakpoint
DROP POLICY "idempotency_keys_select" ON "idempotency_keys";--> statement-breakpoint
CREATE POLICY "idempotency_keys_select" ON "idempotency_keys" FOR SELECT USING ((actor_id = app_actor_id() AND (organization_id = (SELECT session_organization_id()))) OR (app_is_worker() AND expires_at < now()));--> statement-breakpoint
DROP POLICY "idempotency_keys_insert" ON "idempotency_keys";--> statement-breakpoint
CREATE POLICY "idempotency_keys_insert" ON "idempotency_keys" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY "idempotency_keys_update" ON "idempotency_keys";--> statement-breakpoint
CREATE POLICY "idempotency_keys_update" ON "idempotency_keys" FOR UPDATE USING (actor_id = app_actor_id() AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = app_actor_id() AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "idempotency_keys_delete" ON "idempotency_keys";--> statement-breakpoint
CREATE POLICY "idempotency_keys_delete" ON "idempotency_keys" FOR DELETE USING ((actor_id = app_actor_id() AND (organization_id = (SELECT session_organization_id())) AND (state = 'in_flight' OR expires_at < now())) OR (app_is_worker() AND expires_at < now()));
