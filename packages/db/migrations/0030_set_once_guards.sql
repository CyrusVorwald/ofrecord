-- Every set-once table is frozen but its granted columns, whatever the role (docs/security.md).
-- Rendered by `pnpm --filter @ofrecord/db render sessions magic_links notifications role_grants`.
CREATE TRIGGER sessions_frozen_columns BEFORE UPDATE ON "sessions" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('last_seen_at', 'revoked_at');--> statement-breakpoint
CREATE TRIGGER magic_links_frozen_columns BEFORE UPDATE ON "magic_links" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('used_at', 'revoked_at');--> statement-breakpoint
CREATE TRIGGER notifications_frozen_columns BEFORE UPDATE ON "notifications" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('sent_at', 'dropped_at', 'drop_reason', 'provider_message_id');--> statement-breakpoint
CREATE TRIGGER role_grants_frozen_columns BEFORE UPDATE ON "role_grants" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('revoked_at');--> statement-breakpoint

-- A read marker only moves forward: the send job drops a notice the marker has passed.
CREATE FUNCTION case_reads_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF NEW.read_through < OLD.read_through THEN
    RAISE EXCEPTION 'A read marker only moves forward.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER case_reads_guard_update BEFORE UPDATE ON "case_reads" FOR EACH ROW EXECUTE FUNCTION case_reads_guard_update();--> statement-breakpoint

-- A Case's version is the last history sequence, written by the numbering trigger alone: it runs as
-- the owner, under the acting session's policies, and the application role loses the column.
ALTER FUNCTION case_history_number() SECURITY DEFINER;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION case_history_number() FROM PUBLIC;--> statement-breakpoint
-- Rendered by `pnpm --filter @ofrecord/db render cases organizations audit_events comment_versions`.
REVOKE UPDATE ON "cases" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "cases" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (process_version_id, final_state, ended_at, title) ON "cases" TO ofrecord_app;--> statement-breakpoint

-- The slug finds an Organization only before a session is bound; an unbound session writes the
-- audit log under its Organization's System Actor; a comment version's subquery reads no column of
-- the new row, so it is planned once per statement.
DROP POLICY "organizations_select" ON "organizations";--> statement-breakpoint
CREATE POLICY "organizations_select" ON "organizations" FOR SELECT USING (id = (SELECT app_organization_id()) OR (slug = NULLIF(current_setting('app.organization_slug', true), '') AND (SELECT app_actor_id()) IS NULL));--> statement-breakpoint
DROP POLICY "audit_events_insert" ON "audit_events";--> statement-breakpoint
CREATE POLICY "audit_events_insert" ON "audit_events" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND organization_id = (SELECT app_organization_id()) AND created_by_actor_id = (SELECT system_actor_id FROM organizations WHERE id = (SELECT app_organization_id()))));--> statement-breakpoint
DROP POLICY "comment_versions_insert" ON "comment_versions";--> statement-breakpoint
CREATE POLICY "comment_versions_insert" ON "comment_versions" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND (comment_id, COALESCE(case_id, record_id)) IN (SELECT c.id, COALESCE(c.case_id, c.record_id) FROM comments c WHERE c.author_actor_id = (SELECT app_actor_id()) AND c.deleted_at IS NULL) AND ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));
