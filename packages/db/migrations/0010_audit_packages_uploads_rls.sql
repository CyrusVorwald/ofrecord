-- Policies, grants, and triggers for pending uploads and Audit packages (work package 8), rendered by `pnpm --filter @ofrecord/db render` plus the hand-written rules below.
-- docs/data-model.md, docs/security.md, and docs/tenancy-and-authorization.md are the specification.

-- 1. A Version records a change at its source once and the moment it became ready once; its status still moves forward only.
GRANT UPDATE (source_changed_at, ready_at) ON "document_versions" TO ofrecord_app;--> statement-breakpoint
CREATE OR REPLACE FUNCTION document_versions_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF (NEW.id, NEW.organization_id, NEW.project_id, NEW.document_id, NEW.version_number, NEW.file_id, NEW.source,
      NEW.source_item_id, NEW.source_version, NEW.source_account, NEW.channel, NEW.note, NEW.created_at, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.project_id, OLD.document_id, OLD.version_number, OLD.file_id, OLD.source,
      OLD.source_item_id, OLD.source_version, OLD.source_account, OLD.channel, OLD.note, OLD.created_at, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'A version cannot be changed. Add a new version instead.' USING ERRCODE = 'check_violation';
  END IF;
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

-- 2. A pending upload is read and confirmed by its creator; the worker reads and deletes expired ones, confirmed or not, across Organizations.
ALTER TABLE "pending_uploads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "pending_uploads" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "pending_uploads_select" ON "pending_uploads" FOR SELECT USING ((organization_id = session_organization_id() AND created_by_actor_id = app_actor_id()) OR (app_is_worker() AND expires_at < now()));--> statement-breakpoint
CREATE POLICY "pending_uploads_insert" ON "pending_uploads" FOR INSERT WITH CHECK (organization_id = session_organization_id() AND created_by_actor_id = app_actor_id() AND (project_id IS NULL OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "pending_uploads_update" ON "pending_uploads" FOR UPDATE USING (organization_id = session_organization_id() AND created_by_actor_id = app_actor_id()) WITH CHECK (organization_id = session_organization_id() AND created_by_actor_id = app_actor_id());--> statement-breakpoint
CREATE POLICY "pending_uploads_delete" ON "pending_uploads" FOR DELETE USING (app_is_worker() AND expires_at < now());--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "pending_uploads" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (confirmed_at) ON "pending_uploads" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER pending_uploads_owner_scope BEFORE INSERT OR UPDATE ON "pending_uploads" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('document_id', 'documents', 'document');--> statement-breakpoint
CREATE TRIGGER pending_uploads_set_updated_at BEFORE UPDATE ON "pending_uploads" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE FUNCTION pending_uploads_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF (NEW.id, NEW.organization_id, NEW.project_id, NEW.document_id, NEW.storage_key, NEW.content_type, NEW.size_bytes,
      NEW.expires_at, NEW.created_at, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.project_id, OLD.document_id, OLD.storage_key, OLD.content_type, OLD.size_bytes,
      OLD.expires_at, OLD.created_at, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'An upload cannot be changed. It can be confirmed once.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.confirmed_at IS NOT NULL OR NEW.confirmed_at IS NULL THEN
    RAISE EXCEPTION 'An upload is confirmed once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER pending_uploads_guard_update BEFORE UPDATE ON "pending_uploads" FOR EACH ROW EXECUTE FUNCTION pending_uploads_guard_update();--> statement-breakpoint

-- 3. An Audit package is read and written as its Case is; it is finished once, as ready or failed, and never deleted.
ALTER TABLE "audit_packages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_packages" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "audit_packages_select" ON "audit_packages" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "audit_packages_insert" ON "audit_packages" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "audit_packages_update" ON "audit_packages" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "audit_packages" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (status, failure_reason, file_id, package_hash, manifest_hash, generator_version, generated_at) ON "audit_packages" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER audit_packages_owner_scope BEFORE INSERT OR UPDATE ON "audit_packages" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER audit_packages_set_updated_at BEFORE UPDATE ON "audit_packages" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE FUNCTION audit_packages_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF (NEW.id, NEW.organization_id, NEW.project_id, NEW.case_id, NEW.as_of, NEW.formats, NEW.generated_by_actor_id,
      NEW.job_id, NEW.created_at, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.project_id, OLD.case_id, OLD.as_of, OLD.formats, OLD.generated_by_actor_id,
      OLD.job_id, OLD.created_at, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'An audit package cannot be changed. Generate a new one instead.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'queued' THEN
    RAISE EXCEPTION 'A finished audit package cannot be changed.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status NOT IN ('ready', 'failed') THEN
    RAISE EXCEPTION 'An audit package is finished once, as ready or failed.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER audit_packages_guard_update BEFORE UPDATE ON "audit_packages" FOR EACH ROW EXECUTE FUNCTION audit_packages_guard_update();--> statement-breakpoint

-- 4. A File is also visible through a visible Audit package, so the requester and every Member of the Project can download it.
DROP POLICY "files_select" ON "files";--> statement-breakpoint
CREATE POLICY "files_select" ON "files" FOR SELECT USING (organization_id = session_organization_id() AND (created_by_actor_id = app_actor_id() OR id IN (SELECT file_id FROM document_versions) OR id IN (SELECT file_id FROM renditions WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM audit_packages WHERE file_id IS NOT NULL)));
