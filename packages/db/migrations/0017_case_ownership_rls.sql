-- Case ownership (docs/tenancy-and-authorization.md, Case ownership): row-level security for
-- case_participants, rendered by `pnpm --filter @ofrecord/db render case_participants`, the triggers
-- that record a Case's participants, and the read policies that narrow a Case's rows to its own.
ALTER TABLE "case_participants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_participants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "case_participants_select" ON "case_participants" FOR SELECT USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "case_participants_insert" ON "case_participants" FOR INSERT WITH CHECK (pg_trigger_depth() > 0 AND (organization_id = session_organization_id()));--> statement-breakpoint
GRANT SELECT, INSERT ON "case_participants" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "case_participants" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER case_participants_owner_scope BEFORE INSERT OR UPDATE ON "case_participants" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE FUNCTION own_case_ids() RETURNS uuid[]
  LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$ SELECT ARRAY(SELECT p.case_id FROM case_participants p WHERE p.actor_id = (SELECT app_actor_id())) $fn$;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION own_case_ids() TO ofrecord_app;--> statement-breakpoint
CREATE FUNCTION case_participants_add() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE
  participant_case uuid;
  participant uuid;
BEGIN
  EXECUTE format('SELECT ($1).%I, ($1).%I', TG_ARGV[0], TG_ARGV[1]) INTO participant_case, participant USING NEW;
  IF participant IS NOT NULL THEN
    INSERT INTO case_participants (id, organization_id, project_id, case_id, actor_id, created_by_actor_id)
    VALUES (NEW.id, NEW.organization_id, NEW.project_id, participant_case, participant, NEW.created_by_actor_id)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER cases_participants AFTER INSERT ON "cases" FOR EACH ROW EXECUTE FUNCTION case_participants_add('id', 'created_by_actor_id');--> statement-breakpoint
CREATE TRIGGER assignments_participants AFTER INSERT ON "assignments" FOR EACH ROW EXECUTE FUNCTION case_participants_add('case_id', 'assignee_actor_id');--> statement-breakpoint
CREATE TRIGGER decisions_participants AFTER INSERT ON "decisions" FOR EACH ROW EXECUTE FUNCTION case_participants_add('case_id', 'actor_id');--> statement-breakpoint
ALTER TABLE "case_participants" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assignments" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "decisions" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "evidence" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_versions" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
INSERT INTO "case_participants" (id, organization_id, project_id, case_id, actor_id, created_by_actor_id)
SELECT s.id, s.organization_id, s.project_id, s.case_id, s.actor_id, s.created_by_actor_id
  FROM (SELECT id, organization_id, project_id, id AS case_id, created_by_actor_id AS actor_id, created_by_actor_id FROM "cases"
        UNION ALL
        SELECT id, organization_id, project_id, case_id, assignee_actor_id, created_by_actor_id FROM "assignments" WHERE assignee_actor_id IS NOT NULL
        UNION ALL
        SELECT id, organization_id, project_id, case_id, actor_id, created_by_actor_id FROM "decisions") s
    ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE "evidence" e SET document_id = v.document_id
  FROM "document_versions" v
 WHERE v.id = e.document_version_id AND e.document_id IS NULL;--> statement-breakpoint
ALTER TABLE "case_participants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assignments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "decisions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "evidence" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- The check holds once the backfill has named every cited Version's Document.
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_payload_check" CHECK (("evidence"."kind" = 'document' and "evidence"."document_version_id" is not null and "evidence"."document_id" is not null and "evidence"."form_response_id" is null) or ("evidence"."kind" = 'form_response' and "evidence"."form_response_id" is not null and "evidence"."document_version_id" is null and "evidence"."document_id" is null));--> statement-breakpoint
DROP POLICY "cases_select" ON "cases";--> statement-breakpoint
CREATE POLICY "cases_select" ON "cases" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((created_by_actor_id = app_actor_id() OR id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "case_requirements_select" ON "case_requirements";--> statement-breakpoint
CREATE POLICY "case_requirements_select" ON "case_requirements" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "assignments_select" ON "assignments";--> statement-breakpoint
CREATE POLICY "assignments_select" ON "assignments" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "decisions_select" ON "decisions";--> statement-breakpoint
CREATE POLICY "decisions_select" ON "decisions" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "evidence_select" ON "evidence";--> statement-breakpoint
CREATE POLICY "evidence_select" ON "evidence" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "case_history_select" ON "case_history";--> statement-breakpoint
CREATE POLICY "case_history_select" ON "case_history" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "audit_packages_select" ON "audit_packages";--> statement-breakpoint
CREATE POLICY "audit_packages_select" ON "audit_packages" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "form_responses_select" ON "form_responses";--> statement-breakpoint
CREATE POLICY "form_responses_select" ON "form_responses" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((created_by_actor_id = app_actor_id() OR id IN (SELECT form_response_id FROM evidence WHERE form_response_id IS NOT NULL) OR id IN (SELECT intake_form_response_id FROM cases WHERE intake_form_response_id IS NOT NULL)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "magic_links_select" ON "magic_links";--> statement-breakpoint
CREATE POLICY "magic_links_select" ON "magic_links" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((assignment_id IN (SELECT id FROM assignments)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (app_actor_id() IS NULL AND token_hash = NULLIF(current_setting('app.magic_link_hash', true), '')) OR (app_is_worker() AND expires_at < now()));--> statement-breakpoint
DROP POLICY "records_select" ON "records";--> statement-breakpoint
CREATE POLICY "records_select" ON "records" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((created_by_actor_id = app_actor_id() OR id IN (SELECT record_id FROM cases)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "attribute_values_select" ON "attribute_values";--> statement-breakpoint
CREATE POLICY "attribute_values_select" ON "attribute_values" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[]) OR record_id IN (SELECT id FROM records)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "comments_select" ON "comments";--> statement-breakpoint
CREATE POLICY "comments_select" ON "comments" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[]) OR record_id IN (SELECT id FROM records)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "events_select" ON "events";--> statement-breakpoint
CREATE POLICY "events_select" ON "events" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id IS NULL OR case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR app_is_worker());--> statement-breakpoint
DROP POLICY "notifications_select" ON "notifications";--> statement-breakpoint
CREATE POLICY "notifications_select" ON "notifications" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id IS NULL OR case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "documents_select" ON "documents";--> statement-breakpoint
CREATE POLICY "documents_select" ON "documents" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((created_by_actor_id = app_actor_id() OR id IN (SELECT document_id FROM evidence WHERE document_id IS NOT NULL)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "document_versions_select" ON "document_versions";--> statement-breakpoint
CREATE POLICY "document_versions_select" ON "document_versions" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((document_id IN (SELECT id FROM documents)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "renditions_select" ON "renditions";--> statement-breakpoint
CREATE POLICY "renditions_select" ON "renditions" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((document_version_id IN (SELECT id FROM document_versions)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "idempotency_keys_select" ON "idempotency_keys";--> statement-breakpoint
CREATE POLICY "idempotency_keys_select" ON "idempotency_keys" FOR SELECT USING ((actor_id = app_actor_id() AND (organization_id = session_organization_id())) OR (app_is_worker() AND expires_at < now()));--> statement-breakpoint
DROP POLICY "idempotency_keys_update" ON "idempotency_keys";--> statement-breakpoint
CREATE POLICY "idempotency_keys_update" ON "idempotency_keys" FOR UPDATE USING (actor_id = app_actor_id() AND (organization_id = session_organization_id())) WITH CHECK (actor_id = app_actor_id() AND (organization_id = session_organization_id()));--> statement-breakpoint
DROP POLICY "idempotency_keys_delete" ON "idempotency_keys";--> statement-breakpoint
CREATE POLICY "idempotency_keys_delete" ON "idempotency_keys" FOR DELETE USING ((actor_id = app_actor_id() AND (organization_id = session_organization_id()) AND (state = 'in_flight' OR expires_at < now())) OR (expires_at < now() AND app_is_worker()));
