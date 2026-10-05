CREATE INDEX "assignments_open_idx" ON "assignments" USING btree ("id") WHERE "assignments"."status" = 'open';--> statement-breakpoint
CREATE INDEX "cases_open_project_updated_idx" ON "cases" USING btree ("project_id","updated_at","id") WHERE "cases"."final_state" is null;--> statement-breakpoint
-- Every session function in a policy is read once per statement, as a scalar subquery; each policy
-- whose rendering changed is recreated as `pnpm --filter @ofrecord/db render` prints it.
DROP POLICY "organizations_select" ON "organizations";--> statement-breakpoint
CREATE POLICY "organizations_select" ON "organizations" FOR SELECT USING (id = (SELECT app_organization_id()) OR slug = NULLIF(current_setting('app.organization_slug', true), ''));--> statement-breakpoint
DROP POLICY "organizations_insert" ON "organizations";--> statement-breakpoint
CREATE POLICY "organizations_insert" ON "organizations" FOR INSERT WITH CHECK (id = (SELECT app_organization_id()) AND system_actor_id = (SELECT app_actor_id()));--> statement-breakpoint
DROP POLICY "actors_select" ON "actors";--> statement-breakpoint
CREATE POLICY "actors_select" ON "actors" FOR SELECT USING (organization_id = (SELECT app_organization_id()));--> statement-breakpoint
DROP POLICY "actors_insert" ON "actors";--> statement-breakpoint
CREATE POLICY "actors_insert" ON "actors" FOR INSERT WITH CHECK (organization_id = (SELECT app_organization_id()) AND (organization_id = (SELECT session_organization_id()) OR (id = (SELECT app_actor_id()) AND id = (SELECT system_actor_id FROM organizations WHERE id = (SELECT app_organization_id())))));--> statement-breakpoint
DROP POLICY "members_select" ON "members";--> statement-breakpoint
CREATE POLICY "members_select" ON "members" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND organization_id = (SELECT app_organization_id()) AND idp_issuer = NULLIF(current_setting('app.idp_issuer', true), '') AND idp_subject = NULLIF(current_setting('app.idp_subject', true), '')));--> statement-breakpoint
DROP POLICY "role_grants_select" ON "role_grants";--> statement-breakpoint
CREATE POLICY "role_grants_select" ON "role_grants" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR member_id IN (SELECT id FROM members WHERE actor_id = (SELECT app_actor_id())));--> statement-breakpoint
DROP POLICY "records_select" ON "records";--> statement-breakpoint
CREATE POLICY "records_select" ON "records" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT record_id FROM cases)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "cases_select" ON "cases";--> statement-breakpoint
CREATE POLICY "cases_select" ON "cases" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((created_by_actor_id = (SELECT app_actor_id()) OR id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "documents_select" ON "documents";--> statement-breakpoint
CREATE POLICY "documents_select" ON "documents" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT document_id FROM evidence WHERE document_id IS NOT NULL)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "files_select" ON "files";--> statement-breakpoint
CREATE POLICY "files_select" ON "files" FOR SELECT USING (organization_id = (SELECT session_organization_id()) AND (created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT file_id FROM document_versions) OR id IN (SELECT file_id FROM renditions WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM audit_packages WHERE file_id IS NOT NULL)));--> statement-breakpoint
DROP POLICY "pending_uploads_select" ON "pending_uploads";--> statement-breakpoint
CREATE POLICY "pending_uploads_select" ON "pending_uploads" FOR SELECT USING ((organization_id = (SELECT session_organization_id()) AND created_by_actor_id = (SELECT app_actor_id())) OR ((SELECT app_is_worker()) AND expires_at < now()));--> statement-breakpoint
DROP POLICY "pending_uploads_insert" ON "pending_uploads";--> statement-breakpoint
CREATE POLICY "pending_uploads_insert" ON "pending_uploads" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()) AND created_by_actor_id = (SELECT app_actor_id()) AND (project_id IS NULL OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
DROP POLICY "pending_uploads_update" ON "pending_uploads";--> statement-breakpoint
CREATE POLICY "pending_uploads_update" ON "pending_uploads" FOR UPDATE USING (organization_id = (SELECT session_organization_id()) AND created_by_actor_id = (SELECT app_actor_id())) WITH CHECK (organization_id = (SELECT session_organization_id()) AND created_by_actor_id = (SELECT app_actor_id()));--> statement-breakpoint
DROP POLICY "pending_uploads_delete" ON "pending_uploads";--> statement-breakpoint
CREATE POLICY "pending_uploads_delete" ON "pending_uploads" FOR DELETE USING ((SELECT app_is_worker()) AND expires_at < now());--> statement-breakpoint
DROP POLICY "form_responses_select" ON "form_responses";--> statement-breakpoint
CREATE POLICY "form_responses_select" ON "form_responses" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT form_response_id FROM evidence WHERE form_response_id IS NOT NULL) OR id IN (SELECT intake_form_response_id FROM cases WHERE intake_form_response_id IS NOT NULL)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "comments_update" ON "comments";--> statement-breakpoint
CREATE POLICY "comments_update" ON "comments" FOR UPDATE USING ((author_actor_id = (SELECT app_actor_id()) OR project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) AND ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK ((author_actor_id = (SELECT app_actor_id()) OR project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) AND deleted_by_actor_id = (SELECT app_actor_id()) AND ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
DROP POLICY "comment_versions_insert" ON "comment_versions";--> statement-breakpoint
CREATE POLICY "comment_versions_insert" ON "comment_versions" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND comment_id IN (SELECT c.id FROM comments c WHERE c.author_actor_id = (SELECT app_actor_id()) AND c.deleted_at IS NULL AND c.case_id IS NOT DISTINCT FROM comment_versions.case_id AND c.record_id IS NOT DISTINCT FROM comment_versions.record_id) AND ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
DROP POLICY "case_reads_select" ON "case_reads";--> statement-breakpoint
CREATE POLICY "case_reads_select" ON "case_reads" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
DROP POLICY "case_reads_insert" ON "case_reads";--> statement-breakpoint
CREATE POLICY "case_reads_insert" ON "case_reads" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "case_reads_update" ON "case_reads";--> statement-breakpoint
CREATE POLICY "case_reads_update" ON "case_reads" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "views_select" ON "views";--> statement-breakpoint
CREATE POLICY "views_select" ON "views" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND (is_shared OR owner_actor_id = (SELECT app_actor_id())));--> statement-breakpoint
DROP POLICY "views_insert" ON "views";--> statement-breakpoint
CREATE POLICY "views_insert" ON "views" FOR INSERT WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND project_id = ANY((SELECT visible_project_ids())::uuid[]) AND ((NOT is_shared AND owner_actor_id = (SELECT app_actor_id())) OR (is_shared AND ((owner_actor_id = (SELECT app_actor_id()) AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])))));--> statement-breakpoint
DROP POLICY "views_update" ON "views";--> statement-breakpoint
CREATE POLICY "views_update" ON "views" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND ((NOT is_shared AND owner_actor_id = (SELECT app_actor_id())) OR (is_shared AND ((owner_actor_id = (SELECT app_actor_id()) AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[]))))) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND ((NOT is_shared AND owner_actor_id = (SELECT app_actor_id())) OR (is_shared AND ((owner_actor_id = (SELECT app_actor_id()) AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])))));--> statement-breakpoint
DROP POLICY "views_delete" ON "views";--> statement-breakpoint
CREATE POLICY "views_delete" ON "views" FOR DELETE USING (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND ((NOT is_shared AND owner_actor_id = (SELECT app_actor_id())) OR (is_shared AND ((owner_actor_id = (SELECT app_actor_id()) AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])))));--> statement-breakpoint
DROP POLICY "magic_links_select" ON "magic_links";--> statement-breakpoint
CREATE POLICY "magic_links_select" ON "magic_links" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((assignment_id IN (SELECT id FROM assignments)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR ((SELECT app_actor_id()) IS NULL AND token_hash = NULLIF(current_setting('app.magic_link_hash', true), '')) OR ((SELECT app_is_worker()) AND expires_at < now()));--> statement-breakpoint
DROP POLICY "magic_links_delete" ON "magic_links";--> statement-breakpoint
CREATE POLICY "magic_links_delete" ON "magic_links" FOR DELETE USING ((SELECT app_is_worker()) AND expires_at < now());--> statement-breakpoint
DROP POLICY "sessions_select" ON "sessions";--> statement-breakpoint
CREATE POLICY "sessions_select" ON "sessions" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND token_hash = NULLIF(current_setting('app.session_token_hash', true), '')) OR ((SELECT app_is_worker()) AND expires_at < now()));--> statement-breakpoint
DROP POLICY "sessions_delete" ON "sessions";--> statement-breakpoint
CREATE POLICY "sessions_delete" ON "sessions" FOR DELETE USING ((SELECT app_is_worker()) AND expires_at < now());--> statement-breakpoint
DROP POLICY "audit_events_insert" ON "audit_events";--> statement-breakpoint
CREATE POLICY "audit_events_insert" ON "audit_events" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND organization_id = (SELECT app_organization_id())));--> statement-breakpoint
DROP POLICY "events_select" ON "events";--> statement-breakpoint
CREATE POLICY "events_select" ON "events" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id IS NULL OR case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (SELECT app_is_worker()));--> statement-breakpoint
DROP POLICY "jobs_select" ON "jobs";--> statement-breakpoint
CREATE POLICY "jobs_select" ON "jobs" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR (SELECT app_is_worker()));--> statement-breakpoint
DROP POLICY "jobs_update" ON "jobs";--> statement-breakpoint
CREATE POLICY "jobs_update" ON "jobs" FOR UPDATE USING (organization_id = (SELECT session_organization_id()) OR (SELECT app_is_worker())) WITH CHECK (organization_id = (SELECT session_organization_id()) OR (SELECT app_is_worker()));--> statement-breakpoint
DROP POLICY "jobs_delete" ON "jobs";--> statement-breakpoint
CREATE POLICY "jobs_delete" ON "jobs" FOR DELETE USING (completed_at IS NOT NULL AND (organization_id = (SELECT session_organization_id()) OR (SELECT app_is_worker())));--> statement-breakpoint
DROP POLICY "idempotency_keys_select" ON "idempotency_keys";--> statement-breakpoint
CREATE POLICY "idempotency_keys_select" ON "idempotency_keys" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_is_worker()) AND expires_at < now()));--> statement-breakpoint
DROP POLICY "idempotency_keys_update" ON "idempotency_keys";--> statement-breakpoint
CREATE POLICY "idempotency_keys_update" ON "idempotency_keys" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "idempotency_keys_delete" ON "idempotency_keys";--> statement-breakpoint
CREATE POLICY "idempotency_keys_delete" ON "idempotency_keys" FOR DELETE USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())) AND (state = 'in_flight' OR expires_at < now())) OR ((SELECT app_is_worker()) AND expires_at < now()));
