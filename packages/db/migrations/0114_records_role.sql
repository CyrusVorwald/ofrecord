-- The records role (wave 6 fix, static review DB-2 to DB-4; ADR 0018, section 8; docs/tenancy-and-
-- authorization.md, The records functions). The records functions judged a legal hold as the
-- migrating owner, widening row security by a session variable (`app.records_function`) that any
-- role but `ofrecord_app` could set, with no Organization bound, and in dev the owner is a
-- superuser that row security does not bind. They now run as `ofrecord_records`: no login, no
-- inheritance, no bypass of row security, the owner of those functions alone. On each table they
-- touch it holds one policy of its own, `TO ofrecord_records`, bound to the session's Organization,
-- and exactly the writes they make; no variable opens anything. Rendered by policies.ts
-- (`recordsAccess`, `renderRecordsPolicies`, `renderRecordsGrants`).
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ofrecord_records') THEN
    CREATE ROLE ofrecord_records NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  BEGIN
    IF NOT pg_has_role(current_user, 'ofrecord_records', 'MEMBER') THEN
      -- To give it the functions, never to hold its policies: without inheritance.
      EXECUTE format('GRANT ofrecord_records TO %I WITH INHERIT FALSE, SET TRUE', current_user);
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'ofrecord: the migrating role cannot grant itself ofrecord_records; grant it out of band before migrating.';
  END;
END
$do$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO ofrecord_records;--> statement-breakpoint
-- Every policy of the tables the records functions touch, without the variable's branch, and the role's own.
DROP POLICY IF EXISTS "legal_holds_select" ON "legal_holds";--> statement-breakpoint
DROP POLICY IF EXISTS "legal_holds_insert" ON "legal_holds";--> statement-breakpoint
DROP POLICY IF EXISTS "legal_holds_update" ON "legal_holds";--> statement-breakpoint
DROP POLICY IF EXISTS "legal_holds_delete" ON "legal_holds";--> statement-breakpoint
CREATE POLICY "legal_holds_select" ON "legal_holds" FOR SELECT USING ((SELECT holds_organization_permission('org.records.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "legal_holds_insert" ON "legal_holds" FOR INSERT WITH CHECK ((SELECT holds_organization_permission('org.records.manage')) AND created_by_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "legal_holds_update" ON "legal_holds" FOR UPDATE USING ((SELECT holds_organization_permission('org.records.manage')) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((SELECT holds_organization_permission('org.records.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "legal_holds_records_select" ON "legal_holds" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY IF EXISTS "organization_settings_select" ON "organization_settings";--> statement-breakpoint
DROP POLICY IF EXISTS "organization_settings_insert" ON "organization_settings";--> statement-breakpoint
DROP POLICY IF EXISTS "organization_settings_update" ON "organization_settings";--> statement-breakpoint
DROP POLICY IF EXISTS "organization_settings_delete" ON "organization_settings";--> statement-breakpoint
CREATE POLICY "organization_settings_select" ON "organization_settings" FOR SELECT USING (organization_id = ANY((SELECT visible_organization_ids())::uuid[]) OR (SELECT app_is_worker()));--> statement-breakpoint
CREATE POLICY "organization_settings_insert" ON "organization_settings" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "organization_settings_update" ON "organization_settings" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "organization_settings_records_select" ON "organization_settings" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY IF EXISTS "meetings_select" ON "meetings";--> statement-breakpoint
DROP POLICY IF EXISTS "meetings_insert" ON "meetings";--> statement-breakpoint
DROP POLICY IF EXISTS "meetings_update" ON "meetings";--> statement-breakpoint
DROP POLICY IF EXISTS "meetings_delete" ON "meetings";--> statement-breakpoint
CREATE POLICY "meetings_select" ON "meetings" FOR SELECT USING (id NOT IN (SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id NOT IN (SELECT id FROM cases)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "meetings_insert" ON "meetings" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "meetings_update" ON "meetings" FOR UPDATE USING (id NOT IN (SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id NOT IN (SELECT id FROM cases)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "meetings_records_select" ON "meetings" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY IF EXISTS "meeting_cases_select" ON "meeting_cases";--> statement-breakpoint
DROP POLICY IF EXISTS "meeting_cases_insert" ON "meeting_cases";--> statement-breakpoint
DROP POLICY IF EXISTS "meeting_cases_update" ON "meeting_cases";--> statement-breakpoint
DROP POLICY IF EXISTS "meeting_cases_delete" ON "meeting_cases";--> statement-breakpoint
CREATE POLICY "meeting_cases_select" ON "meeting_cases" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "meeting_cases_insert" ON "meeting_cases" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "meeting_cases_records_select" ON "meeting_cases" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY IF EXISTS "meeting_attendees_select" ON "meeting_attendees";--> statement-breakpoint
DROP POLICY IF EXISTS "meeting_attendees_insert" ON "meeting_attendees";--> statement-breakpoint
DROP POLICY IF EXISTS "meeting_attendees_update" ON "meeting_attendees";--> statement-breakpoint
DROP POLICY IF EXISTS "meeting_attendees_delete" ON "meeting_attendees";--> statement-breakpoint
CREATE POLICY "meeting_attendees_select" ON "meeting_attendees" FOR SELECT USING (meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "meeting_attendees_insert" ON "meeting_attendees" FOR INSERT WITH CHECK (meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "meeting_attendees_update" ON "meeting_attendees" FOR UPDATE USING (meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "meeting_attendees_records_select" ON "meeting_attendees" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY IF EXISTS "transcript_segments_select" ON "transcript_segments";--> statement-breakpoint
DROP POLICY IF EXISTS "transcript_segments_insert" ON "transcript_segments";--> statement-breakpoint
DROP POLICY IF EXISTS "transcript_segments_update" ON "transcript_segments";--> statement-breakpoint
DROP POLICY IF EXISTS "transcript_segments_delete" ON "transcript_segments";--> statement-breakpoint
CREATE POLICY "transcript_segments_select" ON "transcript_segments" FOR SELECT USING ((meeting_id IN (SELECT meeting_id FROM meeting_attendees WHERE actor_id = (SELECT app_actor_id()) AND kind = 'member') OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())) AND meeting_id IN (SELECT id FROM meetings WHERE source = 'teams'))) AND meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "transcript_segments_insert" ON "transcript_segments" FOR INSERT WITH CHECK ((meeting_id IN (SELECT id FROM meetings WHERE capture_actor_id = (SELECT app_actor_id())) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())) AND meeting_id IN (SELECT id FROM meetings WHERE source = 'teams'))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "transcript_segments_records_select" ON "transcript_segments" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "transcript_segments_records_update" ON "transcript_segments" FOR UPDATE TO ofrecord_records USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "transcript_segments_records_delete" ON "transcript_segments" FOR DELETE TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY IF EXISTS "personal_notes_select" ON "personal_notes";--> statement-breakpoint
DROP POLICY IF EXISTS "personal_notes_insert" ON "personal_notes";--> statement-breakpoint
DROP POLICY IF EXISTS "personal_notes_update" ON "personal_notes";--> statement-breakpoint
DROP POLICY IF EXISTS "personal_notes_delete" ON "personal_notes";--> statement-breakpoint
CREATE POLICY "personal_notes_select" ON "personal_notes" FOR SELECT USING (owner_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "personal_notes_insert" ON "personal_notes" FOR INSERT WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "personal_notes_update" ON "personal_notes" FOR UPDATE USING (owner_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "personal_notes_records_select" ON "personal_notes" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "personal_notes_records_delete" ON "personal_notes" FOR DELETE TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY IF EXISTS "unsent_texts_select" ON "unsent_texts";--> statement-breakpoint
DROP POLICY IF EXISTS "unsent_texts_insert" ON "unsent_texts";--> statement-breakpoint
DROP POLICY IF EXISTS "unsent_texts_update" ON "unsent_texts";--> statement-breakpoint
DROP POLICY IF EXISTS "unsent_texts_delete" ON "unsent_texts";--> statement-breakpoint
CREATE POLICY "unsent_texts_select" ON "unsent_texts" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_is_worker()) AND updated_at < now() - interval '30 days'));--> statement-breakpoint
CREATE POLICY "unsent_texts_insert" ON "unsent_texts" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (case_id IS NULL OR case_id IN (SELECT id FROM cases)) AND (record_id IS NULL OR record_id IN (SELECT id FROM records)) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "unsent_texts_update" ON "unsent_texts" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (case_id IS NULL OR case_id IN (SELECT id FROM cases)) AND (record_id IS NULL OR record_id IN (SELECT id FROM records)) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "unsent_texts_delete" ON "unsent_texts" FOR DELETE USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_is_worker()) AND updated_at < now() - interval '30 days'));--> statement-breakpoint
CREATE POLICY "unsent_texts_records_select" ON "unsent_texts" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY IF EXISTS "context_items_select" ON "context_items";--> statement-breakpoint
DROP POLICY IF EXISTS "context_items_insert" ON "context_items";--> statement-breakpoint
DROP POLICY IF EXISTS "context_items_update" ON "context_items";--> statement-breakpoint
DROP POLICY IF EXISTS "context_items_delete" ON "context_items";--> statement-breakpoint
CREATE POLICY "context_items_select" ON "context_items" FOR SELECT USING ((created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT cl.context_item_id FROM context_links cl WHERE cl.unlinked_at IS NULL AND cl.case_id IN (SELECT id FROM cases))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "context_items_insert" ON "context_items" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "context_items_update" ON "context_items" FOR UPDATE USING ((created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT cl.context_item_id FROM context_links cl WHERE cl.unlinked_at IS NULL AND cl.case_id IN (SELECT id FROM cases))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "context_items_records_select" ON "context_items" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY IF EXISTS "context_links_select" ON "context_links";--> statement-breakpoint
DROP POLICY IF EXISTS "context_links_insert" ON "context_links";--> statement-breakpoint
DROP POLICY IF EXISTS "context_links_update" ON "context_links";--> statement-breakpoint
DROP POLICY IF EXISTS "context_links_delete" ON "context_links";--> statement-breakpoint
CREATE POLICY "context_links_select" ON "context_links" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "context_links_insert" ON "context_links" FOR INSERT WITH CHECK (case_id IN (SELECT id FROM cases) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "context_links_update" ON "context_links" FOR UPDATE USING (case_id IN (SELECT id FROM cases) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "context_links_records_select" ON "context_links" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY IF EXISTS "pages_select" ON "pages";--> statement-breakpoint
DROP POLICY IF EXISTS "pages_insert" ON "pages";--> statement-breakpoint
DROP POLICY IF EXISTS "pages_update" ON "pages";--> statement-breakpoint
DROP POLICY IF EXISTS "pages_delete" ON "pages";--> statement-breakpoint
CREATE POLICY "pages_select" ON "pages" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "pages_insert" ON "pages" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "pages_update" ON "pages" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "pages_records_select" ON "pages" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY IF EXISTS "page_revisions_select" ON "page_revisions";--> statement-breakpoint
DROP POLICY IF EXISTS "page_revisions_insert" ON "page_revisions";--> statement-breakpoint
DROP POLICY IF EXISTS "page_revisions_update" ON "page_revisions";--> statement-breakpoint
DROP POLICY IF EXISTS "page_revisions_delete" ON "page_revisions";--> statement-breakpoint
CREATE POLICY "page_revisions_select" ON "page_revisions" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "page_revisions_insert" ON "page_revisions" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND page_id IN (SELECT id FROM pages) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "page_revisions_records_select" ON "page_revisions" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY IF EXISTS "text_references_select" ON "text_references";--> statement-breakpoint
DROP POLICY IF EXISTS "text_references_insert" ON "text_references";--> statement-breakpoint
DROP POLICY IF EXISTS "text_references_update" ON "text_references";--> statement-breakpoint
DROP POLICY IF EXISTS "text_references_delete" ON "text_references";--> statement-breakpoint
CREATE POLICY "text_references_select" ON "text_references" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[]) OR record_id IN (SELECT id FROM records)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "text_references_insert" ON "text_references" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "text_references_records_select" ON "text_references" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY IF EXISTS "hold_exports_select" ON "hold_exports";--> statement-breakpoint
DROP POLICY IF EXISTS "hold_exports_insert" ON "hold_exports";--> statement-breakpoint
DROP POLICY IF EXISTS "hold_exports_update" ON "hold_exports";--> statement-breakpoint
DROP POLICY IF EXISTS "hold_exports_delete" ON "hold_exports";--> statement-breakpoint
CREATE POLICY "hold_exports_select" ON "hold_exports" FOR SELECT USING (((SELECT holds_organization_permission('org.records.manage')) OR (SELECT holds_organization_permission('org.audit.read'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "hold_exports_insert" ON "hold_exports" FOR INSERT WITH CHECK (false);--> statement-breakpoint
CREATE POLICY "hold_exports_update" ON "hold_exports" FOR UPDATE USING (file_id IS NULL AND (SELECT holds_organization_permission('org.records.manage')) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((SELECT holds_organization_permission('org.records.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "hold_exports_records_insert" ON "hold_exports" FOR INSERT TO ofrecord_records WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY IF EXISTS "disposals_select" ON "disposals";--> statement-breakpoint
DROP POLICY IF EXISTS "disposals_insert" ON "disposals";--> statement-breakpoint
DROP POLICY IF EXISTS "disposals_update" ON "disposals";--> statement-breakpoint
DROP POLICY IF EXISTS "disposals_delete" ON "disposals";--> statement-breakpoint
CREATE POLICY "disposals_select" ON "disposals" FOR SELECT USING (((SELECT holds_organization_permission('org.records.manage')) OR (SELECT holds_organization_permission('org.audit.read'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "disposals_insert" ON "disposals" FOR INSERT WITH CHECK (false);--> statement-breakpoint
CREATE POLICY "disposals_records_select" ON "disposals" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "disposals_records_insert" ON "disposals" FOR INSERT TO ofrecord_records WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
DROP POLICY IF EXISTS "held_copies_select" ON "held_copies";--> statement-breakpoint
DROP POLICY IF EXISTS "held_copies_insert" ON "held_copies";--> statement-breakpoint
DROP POLICY IF EXISTS "held_copies_update" ON "held_copies";--> statement-breakpoint
DROP POLICY IF EXISTS "held_copies_delete" ON "held_copies";--> statement-breakpoint
CREATE POLICY "held_copies_select" ON "held_copies" FOR SELECT USING (false);--> statement-breakpoint
CREATE POLICY "held_copies_insert" ON "held_copies" FOR INSERT WITH CHECK (false);--> statement-breakpoint
CREATE POLICY "held_copies_records_select" ON "held_copies" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "held_copies_records_insert" ON "held_copies" FOR INSERT TO ofrecord_records WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
GRANT SELECT ON "organizations" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "organization_settings" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "projects" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "actors" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "members" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "external_participants" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "roles" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "role_grants" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "actor_grants" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "objects" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "attributes" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "records" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "attribute_values" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "processes" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "process_versions" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "cases" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "case_participants" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "case_requirements" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "assignments" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "document_types" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "documents" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "document_versions" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "renditions" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "files" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "pending_uploads" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "forms" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "form_versions" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "form_responses" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "evidence" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "policies" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "policy_versions" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "case_history" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "unsent_texts" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "delivery_failures" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "decisions" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "check_runs" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "audit_packages" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "audit_package_cases" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "audit_package_renewals" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "delegations" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "project_audit_watches" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "comments" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "comment_versions" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "case_reads" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "inbox_states" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "case_follows" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "notification_preferences" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "view_preferences" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "view_tabs" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "view_favourites" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "view_subscriptions" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "views" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "magic_links" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "notifications" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "sessions" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "audit_events" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "events" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "jobs" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "chat_identities" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "chat_workspaces" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "chat_cards" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "chat_interactions" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "oauth_clients" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "oauth_grants" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "oauth_retired_tokens" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "installations" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "installation_tokens" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "signing_secrets" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "webhooks" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "case_callbacks" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "webhook_deliveries" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "webhook_delivery_attempts" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "email_addresses" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "drafts" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "draft_events" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "draft_outcomes" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "query_runs" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "conversations" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "case_briefs" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "conversation_turns" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "permission_rules" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "permission_modes" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "case_opens" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "assignment_notices" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "pages" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "meetings" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "page_revisions" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "text_references" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "context_items" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "context_links" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "meeting_cases" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "meeting_attendees" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "meeting_consent_events" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT, DELETE ON "transcript_segments" TO ofrecord_records;--> statement-breakpoint
GRANT UPDATE (text, redacted_at) ON "transcript_segments" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT, DELETE ON "personal_notes" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "platform_summaries" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "account_connections" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "platform_subscriptions" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "legal_holds" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT, INSERT ON "hold_exports" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT, INSERT ON "disposals" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT, INSERT ON "held_copies" TO ofrecord_records;--> statement-breakpoint
GRANT SELECT ON "idempotency_keys" TO ofrecord_records;--> statement-breakpoint

-- The records functions, each now without the variable, run as the records role.
CREATE OR REPLACE FUNCTION material_facets(p_kind text, p_id uuid,
    OUT organization_id uuid, OUT case_ids uuid[], OUT meeting_ids uuid[], OUT people uuid[], OUT at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
DECLARE
  m uuid;
BEGIN
  case_ids := '{}'; meeting_ids := '{}'; people := '{}';
  <<body>>
  BEGIN
  IF p_kind IN ('meeting', 'transcript_segment', 'personal_notes') THEN
    IF p_kind = 'transcript_segment' THEN
      SELECT s.meeting_id INTO m FROM transcript_segments s WHERE s.id = p_id;
    ELSIF p_kind = 'personal_notes' THEN
      SELECT n.meeting_id, ARRAY[n.owner_actor_id] INTO m, people FROM personal_notes n WHERE n.id = p_id;
    ELSE
      m := p_id;
    END IF;
    SELECT mt.organization_id, mt.starts_at INTO organization_id, at FROM meetings mt WHERE mt.id = m;
    IF organization_id IS NULL THEN EXIT body; END IF;
    meeting_ids := ARRAY[m];
    case_ids := ARRAY(SELECT mc.case_id FROM meeting_cases mc WHERE mc.meeting_id = m);
    IF p_kind <> 'personal_notes' THEN
      people := ARRAY(
        SELECT a.actor_id FROM meeting_attendees a WHERE a.meeting_id = m AND a.actor_id IS NOT NULL
        UNION SELECT mt.capture_actor_id FROM meetings mt WHERE mt.id = m AND mt.capture_actor_id IS NOT NULL
        UNION SELECT mt.created_by_actor_id FROM meetings mt WHERE mt.id = m);
    END IF;
  ELSIF p_kind = 'unsent_text' THEN
    SELECT u.organization_id, CASE WHEN u.case_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[u.case_id] END,
           ARRAY[u.actor_id], u.updated_at
      INTO organization_id, case_ids, people, at
      FROM unsent_texts u WHERE u.id = p_id;
  ELSIF p_kind = 'context_item' THEN
    SELECT ci.organization_id, ci.occurred_at INTO organization_id, at FROM context_items ci WHERE ci.id = p_id;
    case_ids := ARRAY(SELECT DISTINCT cl.case_id FROM context_links cl WHERE cl.context_item_id = p_id);
    people := ARRAY(
      SELECT x FROM (
        SELECT ci.author_actor_id AS x FROM context_items ci WHERE ci.id = p_id
        UNION SELECT ci.created_by_actor_id FROM context_items ci WHERE ci.id = p_id
        UNION SELECT cl.linked_by_actor_id FROM context_links cl WHERE cl.context_item_id = p_id) q
      WHERE x IS NOT NULL);
  ELSIF p_kind = 'page_revision' THEN
    SELECT p.organization_id, ARRAY[p.case_id],
           CASE WHEN p.meeting_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[p.meeting_id] END,
           ARRAY[r.created_by_actor_id], r.created_at
      INTO organization_id, case_ids, meeting_ids, people, at
      FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE r.id = p_id;
  ELSE
    RAISE EXCEPTION 'There is no material of the kind %.', p_kind USING ERRCODE = 'invalid_parameter_value';
  END IF;
  END body;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION hold_ids_covering(p_kind text, p_id uuid) RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
DECLARE
  f record;
  zone text;
  day date;
  found uuid[] := '{}';
BEGIN
  -- The records role sees only the session's Organization, so an unbound session could judge
  -- nothing held: it is refused instead, and nothing it would delete or change goes.
  IF session_organization_id() IS NULL THEN
    RAISE EXCEPTION 'A legal hold is judged only in a session of its Organization.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO f FROM material_facets(p_kind, p_id);
  IF f.organization_id IS NULL THEN RETURN found; END IF;
  SELECT s.calendar_time_zone INTO zone FROM organization_settings s WHERE s.organization_id = f.organization_id;
  day := (f.at AT TIME ZONE COALESCE(zone, 'UTC'))::date;
  found := ARRAY(
    SELECT h.id FROM legal_holds h
     WHERE h.organization_id = f.organization_id
       AND (h.released_at IS NULL OR (h.released_at > now() - interval '30 days' AND h.protection_ended_at IS NULL))
       AND (h.whole_organization OR h.case_ids && f.case_ids OR h.meeting_ids && f.meeting_ids
            OR h.custodian_actor_ids && f.people)
       AND (h.starts_on IS NULL OR day >= h.starts_on)
       AND (h.ends_on IS NULL OR day <= h.ends_on)
     ORDER BY h.id);
  RETURN found;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION material_held(p_kind text, p_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$ BEGIN RETURN cardinality(hold_ids_covering(p_kind, p_id)) > 0; END $fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION records_uuid() RETURNS uuid
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp
  AS $fn$ BEGIN RETURN encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3) FROM 1 FOR 6), 52, 1), 53, 1), 'hex')::uuid; END $fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION keep_held_copy(p_kind text, p_id uuid, p_organization_id uuid, p_content jsonb,
    p_changed_at timestamptz, p_old_length int, p_new_length int, p_always boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
DECLARE
  covering uuid[] := hold_ids_covering(p_kind, p_id);
BEGIN
  IF cardinality(covering) = 0 THEN RETURN; END IF;
  IF NOT p_always AND p_changed_at > now() - interval '10 minutes' AND p_new_length * 2 >= p_old_length THEN
    RETURN;
  END IF;
  INSERT INTO held_copies (id, organization_id, subject_kind, subject_id, legal_hold_ids, content, content_hash, created_by_actor_id)
  VALUES (records_uuid(), p_organization_id, p_kind, p_id, covering, p_content, records_sha256(p_content::text),
          COALESCE(app_actor_id(), (SELECT o.system_actor_id FROM organizations o WHERE o.id = p_organization_id)));
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION personal_notes_hold_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
BEGIN
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN PERFORM records_lock(OLD.organization_id); END IF;
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL AND material_held('personal_notes', OLD.id) THEN
    RAISE EXCEPTION 'A legal hold covers these notes, so they cannot be deleted.' USING ERRCODE = 'OFRHD';
  END IF;
  IF NEW.content IS DISTINCT FROM OLD.content THEN
    PERFORM keep_held_copy('personal_notes', OLD.id, OLD.organization_id, OLD.content, OLD.updated_at,
      length(records_words(OLD.content)), length(records_words(NEW.content)), false);
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION unsent_texts_hold_delete() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
BEGIN
  -- The purge runs per Organization as its System Actor; an unbound session's delete passes the row over.
  IF session_organization_id() IS NULL OR material_held('unsent_text', OLD.id) THEN RETURN NULL; END IF;
  RETURN OLD;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION unsent_texts_hold_update() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
BEGIN
  IF NEW.body IS DISTINCT FROM OLD.body AND OLD.body <> '' THEN
    PERFORM keep_held_copy('unsent_text', OLD.id, OLD.organization_id,
      jsonb_build_object('place', OLD.place, 'case_id', OLD.case_id, 'record_id', OLD.record_id, 'body', OLD.body),
      OLD.updated_at, length(OLD.body), length(NEW.body), false);
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION context_items_hold_update() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
BEGIN
  IF NEW.body IS DISTINCT FROM OLD.body OR NEW.title IS DISTINCT FROM OLD.title OR NEW.excerpt IS DISTINCT FROM OLD.excerpt THEN
    PERFORM keep_held_copy('context_item', OLD.id, OLD.organization_id,
      jsonb_build_object('title', OLD.title, 'excerpt', OLD.excerpt, 'body', OLD.body, 'url', OLD.url,
                         'occurred_at', OLD.occurred_at, 'content_hash', OLD.content_hash),
      OLD.updated_at, 0, 0, true);
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION records_require_system(p_organization_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
BEGIN
  IF p_organization_id IS NULL OR p_organization_id IS DISTINCT FROM session_organization_id()
     OR app_actor_id() IS DISTINCT FROM (SELECT o.system_actor_id FROM organizations o WHERE o.id = p_organization_id) THEN
    RAISE EXCEPTION 'Only the disposal job removes material.' USING ERRCODE = 'insufficient_privilege';
  END IF;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION dispose_transcript(p_disposal_id uuid, p_meeting_id uuid, p_class text, p_citation text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
DECLARE
  org uuid;
  ids uuid[];
  hashes text[];
BEGIN
  SELECT m.organization_id INTO org FROM meetings m WHERE m.id = p_meeting_id;
  PERFORM records_require_system(org);
  PERFORM records_lock(org);
  IF material_held('meeting', p_meeting_id) THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM text_references r JOIN transcript_segments s ON s.id = r.target_id
                  WHERE r.target_kind = 'transcript_segment' AND s.meeting_id = p_meeting_id) THEN
    SELECT array_agg(s.id ORDER BY s.sequence), array_agg(records_sha256(s.text) ORDER BY s.sequence)
      INTO ids, hashes FROM transcript_segments s WHERE s.meeting_id = p_meeting_id;
  END IF;
  IF ids IS NOT NULL THEN
    DELETE FROM transcript_segments s WHERE s.meeting_id = p_meeting_id;
    INSERT INTO disposals (id, organization_id, subject_kind, meeting_id, retention_class, citation, count, subject_ids, hashes, created_by_actor_id)
    VALUES (p_disposal_id, org, 'transcript_segments', p_meeting_id, p_class, p_citation, cardinality(ids), ids, hashes, app_actor_id());
  END IF;
  RETURN CASE WHEN ids IS NULL THEN NULL ELSE p_disposal_id END;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION dispose_deleted_notes(p_disposal_id uuid, p_meeting_id uuid, p_before timestamptz, p_class text, p_citation text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
DECLARE
  org uuid;
  ids uuid[];
  hashes text[];
BEGIN
  SELECT m.organization_id INTO org FROM meetings m WHERE m.id = p_meeting_id;
  PERFORM records_require_system(org);
  PERFORM records_lock(org);
  SELECT array_agg(n.id ORDER BY n.id), array_agg(records_sha256(n.content::text) ORDER BY n.id)
    INTO ids, hashes FROM personal_notes n
   WHERE n.meeting_id = p_meeting_id AND n.deleted_at IS NOT NULL AND n.deleted_at < p_before
     AND n.added_document_version_id IS NULL AND NOT material_held('personal_notes', n.id);
  IF ids IS NOT NULL THEN
    DELETE FROM personal_notes n WHERE n.id = ANY(ids);
    INSERT INTO disposals (id, organization_id, subject_kind, meeting_id, retention_class, citation, count, subject_ids, hashes, created_by_actor_id)
    VALUES (p_disposal_id, org, 'personal_notes', p_meeting_id, p_class, p_citation, cardinality(ids), ids, hashes, app_actor_id());
  END IF;
  RETURN CASE WHEN ids IS NULL THEN NULL ELSE p_disposal_id END;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION redact_transcript_segment(p_segment_id uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
DECLARE
  seg record;
BEGIN
  SELECT s.id, s.meeting_id, s.text, s.organization_id INTO seg FROM transcript_segments s
   WHERE s.id = p_segment_id AND s.organization_id = session_organization_id() AND s.redacted_at IS NULL FOR UPDATE;
  IF seg.id IS NULL OR NOT EXISTS (
      SELECT 1 FROM meeting_attendees a WHERE a.meeting_id = seg.meeting_id AND a.actor_id = app_actor_id() AND a.kind = 'member'
      UNION ALL SELECT 1 FROM meetings m WHERE m.id = seg.meeting_id AND m.capture_actor_id = app_actor_id()) THEN
    RAISE EXCEPTION 'That segment was not found.' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM records_lock(seg.organization_id);
  IF material_held('transcript_segment', seg.id) THEN
    RAISE EXCEPTION 'A legal hold covers this transcript, so its words cannot be removed.' USING ERRCODE = 'OFRHD';
  END IF;
  UPDATE transcript_segments SET text = '', redacted_at = now() WHERE id = seg.id;
  RETURN records_sha256(seg.text);
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION held_items(p_hold_id uuid) RETURNS TABLE (kind text, id uuid, content jsonb, at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
DECLARE
  h record;
BEGIN
  SELECT * INTO h FROM legal_holds lh WHERE lh.id = p_hold_id;
  IF h.id IS NULL THEN RETURN; END IF;
  RETURN QUERY
  WITH scoped_meetings AS (
    SELECT m.id FROM meetings m
     WHERE m.organization_id = h.organization_id
       AND (h.whole_organization OR m.id = ANY(h.meeting_ids)
         OR m.id IN (SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id = ANY(h.case_ids))
         OR m.id IN (SELECT a.meeting_id FROM meeting_attendees a WHERE a.actor_id = ANY(h.custodian_actor_ids))
         OR m.capture_actor_id = ANY(h.custodian_actor_ids) OR m.created_by_actor_id = ANY(h.custodian_actor_ids))
  ), candidates AS (
    SELECT 'transcript_segment'::text AS kind, s.id,
           jsonb_build_object('meeting_id', s.meeting_id, 'sequence', s.sequence, 'starts_ms', s.starts_ms,
             'ends_ms', s.ends_ms, 'speaker_label', s.speaker_label, 'speaker_actor_id', s.speaker_actor_id,
             'text', s.text, 'redacted_at', s.redacted_at) AS content, s.created_at AS at
      FROM transcript_segments s WHERE s.meeting_id IN (SELECT sm.id FROM scoped_meetings sm)
    UNION ALL
    SELECT 'personal_notes', n.id,
           jsonb_build_object('meeting_id', n.meeting_id, 'owner_actor_id', n.owner_actor_id, 'content', n.content,
             'deleted_at', n.deleted_at), n.updated_at
      FROM personal_notes n
     WHERE n.organization_id = h.organization_id
       AND (h.whole_organization OR n.meeting_id IN (SELECT sm.id FROM scoped_meetings sm)
         OR n.owner_actor_id = ANY(h.custodian_actor_ids))
    UNION ALL
    SELECT 'unsent_text', u.id,
           jsonb_build_object('actor_id', u.actor_id, 'place', u.place, 'case_id', u.case_id, 'record_id', u.record_id,
             'body', u.body), u.updated_at
      FROM unsent_texts u
     WHERE u.organization_id = h.organization_id
       AND (h.whole_organization OR u.case_id = ANY(h.case_ids) OR u.actor_id = ANY(h.custodian_actor_ids))
    UNION ALL
    SELECT 'context_item', ci.id,
           jsonb_build_object('source', ci.source, 'kind', ci.kind, 'url', ci.url, 'title', ci.title, 'excerpt', ci.excerpt,
             'body', ci.body, 'author_name', ci.author_name, 'occurred_at', ci.occurred_at, 'content_hash', ci.content_hash),
           ci.occurred_at
      FROM context_items ci
     WHERE ci.organization_id = h.organization_id
       AND (h.whole_organization OR ci.id IN (SELECT cl.context_item_id FROM context_links cl
                       WHERE cl.case_id = ANY(h.case_ids) OR cl.linked_by_actor_id = ANY(h.custodian_actor_ids))
         OR ci.author_actor_id = ANY(h.custodian_actor_ids) OR ci.created_by_actor_id = ANY(h.custodian_actor_ids))
    UNION ALL
    SELECT 'page_revision', r.id,
           jsonb_build_object('page_id', r.page_id, 'number', r.number, 'content', r.content, 'hash', r.hash), r.created_at
      FROM page_revisions r JOIN pages p ON p.id = r.page_id
     WHERE p.organization_id = h.organization_id
       AND (h.whole_organization OR p.case_id = ANY(h.case_ids) OR p.meeting_id = ANY(h.meeting_ids)
         OR r.created_by_actor_id = ANY(h.custodian_actor_ids))
  ), covered AS (
    SELECT c.* FROM candidates c WHERE p_hold_id = ANY(hold_ids_covering(c.kind, c.id))
  )
  SELECT c.kind, c.id, c.content, c.at FROM covered c
  UNION ALL
  SELECT 'held_copy', hc.id,
         jsonb_build_object('subject_kind', hc.subject_kind, 'subject_id', hc.subject_id, 'content', hc.content,
           'content_hash', hc.content_hash), hc.created_at
    FROM held_copies hc
   WHERE hc.organization_id = h.organization_id
     AND (p_hold_id = ANY(hc.legal_hold_ids) OR (hc.subject_kind, hc.subject_id) IN (SELECT c.kind, c.id FROM covered c));
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION read_held_material(p_hold_id uuid, p_export_id uuid)
    RETURNS TABLE (kind text, id uuid, content jsonb, sha256 text, at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
DECLARE
  h record;
  items jsonb;
BEGIN
  IF NOT holds_organization_permission('org.records.manage') OR app_actor_id() IS NULL THEN
    RAISE EXCEPTION 'Only a records officer exports what a hold covers.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT lh.id, lh.released_at INTO h FROM legal_holds lh
   WHERE lh.id = p_hold_id AND lh.organization_id = session_organization_id();
  IF h.id IS NULL THEN
    RAISE EXCEPTION 'That hold was not found.' USING ERRCODE = 'no_data_found';
  END IF;
  IF h.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'This hold was released, so it can no longer be exported.' USING ERRCODE = 'OFRHR';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('kind', i.kind, 'id', i.id, 'content', i.content,
           'sha256', records_sha256(i.content::text), 'at', i.at) ORDER BY i.kind, i.id), '[]'::jsonb)
    INTO items FROM held_items(p_hold_id) i;
  INSERT INTO hold_exports (id, organization_id, legal_hold_id, items, counts, created_by_actor_id)
  SELECT p_export_id, session_organization_id(), p_hold_id,
         COALESCE(jsonb_agg(jsonb_build_object('kind', x->>'kind', 'id', x->>'id', 'sha256', x->>'sha256')), '[]'::jsonb),
         COALESCE((SELECT jsonb_object_agg(g.k, g.n) FROM (
           SELECT y->>'kind' AS k, count(*) AS n FROM jsonb_array_elements(items) y GROUP BY 1) g), '{}'::jsonb),
         app_actor_id()
    FROM jsonb_array_elements(items) x;
  RETURN QUERY SELECT x->>'kind', (x->>'id')::uuid, x->'content', x->>'sha256', (x->>'at')::timestamptz
    FROM jsonb_array_elements(items) x;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION case_retention(p_case_id uuid, p_as_of timestamptz) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
DECLARE
  org uuid;
  met uuid[];
  result jsonb;
BEGIN
  SELECT c.organization_id INTO org FROM cases c
   WHERE c.id = p_case_id AND c.organization_id = session_organization_id();
  IF org IS NULL THEN RETURN NULL; END IF;
  met := ARRAY(SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id = p_case_id);
  SELECT jsonb_build_object(
    'holds', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', h.id, 'name', h.name, 'kind', h.kind, 'reason', h.reason,
               'placed_at', h.created_at, 'placed_by_actor_id', h.created_by_actor_id,
               'released_at', CASE WHEN h.released_at <= p_as_of THEN h.released_at END,
               'released_by_actor_id', CASE WHEN h.released_at <= p_as_of THEN h.released_by_actor_id END,
               'whole_organization', h.whole_organization)
             ORDER BY h.created_at, h.id)
        FROM legal_holds h
       WHERE h.organization_id = org AND h.created_at <= p_as_of
         AND (h.whole_organization OR p_case_id = ANY(h.case_ids) OR h.meeting_ids && met)), '[]'::jsonb),
    'disposals', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', d.id, 'meeting_id', d.meeting_id, 'retention_class', d.retention_class,
               'citation', d.citation, 'count', d.count, 'subject_ids', to_jsonb(d.subject_ids),
               'hashes', to_jsonb(d.hashes), 'ran_at', d.created_at)
             ORDER BY d.created_at, d.id)
        FROM disposals d
       WHERE d.organization_id = org AND d.subject_kind = 'transcript_segments'
         AND d.meeting_id = ANY(met) AND d.created_at <= p_as_of), '[]'::jsonb))
    INTO result;
  RETURN result;
END
$fn$;--> statement-breakpoint
-- Postgres lets a function change hands only to a role that may create in its schema; the role
-- may for the moment of the change alone.
GRANT CREATE ON SCHEMA public TO ofrecord_records;--> statement-breakpoint
ALTER FUNCTION material_facets(text, uuid) OWNER TO ofrecord_records;--> statement-breakpoint
ALTER FUNCTION hold_ids_covering(text, uuid) OWNER TO ofrecord_records;--> statement-breakpoint
ALTER FUNCTION material_held(text, uuid) OWNER TO ofrecord_records;--> statement-breakpoint
ALTER FUNCTION records_uuid() OWNER TO ofrecord_records;--> statement-breakpoint
ALTER FUNCTION keep_held_copy(text, uuid, uuid, jsonb, timestamptz, int, int, boolean) OWNER TO ofrecord_records;--> statement-breakpoint
ALTER FUNCTION personal_notes_hold_guard() OWNER TO ofrecord_records;--> statement-breakpoint
ALTER FUNCTION unsent_texts_hold_delete() OWNER TO ofrecord_records;--> statement-breakpoint
ALTER FUNCTION unsent_texts_hold_update() OWNER TO ofrecord_records;--> statement-breakpoint
ALTER FUNCTION context_items_hold_update() OWNER TO ofrecord_records;--> statement-breakpoint
ALTER FUNCTION records_require_system(uuid) OWNER TO ofrecord_records;--> statement-breakpoint
ALTER FUNCTION dispose_transcript(uuid, uuid, text, text) OWNER TO ofrecord_records;--> statement-breakpoint
ALTER FUNCTION dispose_deleted_notes(uuid, uuid, timestamptz, text, text) OWNER TO ofrecord_records;--> statement-breakpoint
ALTER FUNCTION redact_transcript_segment(uuid) OWNER TO ofrecord_records;--> statement-breakpoint
ALTER FUNCTION held_items(uuid) OWNER TO ofrecord_records;--> statement-breakpoint
ALTER FUNCTION read_held_material(uuid, uuid) OWNER TO ofrecord_records;--> statement-breakpoint
ALTER FUNCTION case_retention(uuid, timestamptz) OWNER TO ofrecord_records;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM ofrecord_records;--> statement-breakpoint
-- Placing a hold and every removal take the records lock; only they may.
REVOKE EXECUTE ON FUNCTION records_lock(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION records_lock(uuid) TO ofrecord_app, ofrecord_records;--> statement-breakpoint
DROP FUNCTION records_enter();--> statement-breakpoint
DROP FUNCTION records_leave(text);--> statement-breakpoint
DROP FUNCTION app_records_function();
