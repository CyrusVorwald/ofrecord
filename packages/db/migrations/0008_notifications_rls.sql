-- Policies, grants, and triggers for notifications and emailed links (work package 7).
-- docs/data-model.md, docs/security.md, and docs/tenancy-and-authorization.md are the specification.

-- 1. A notice is read and written as its Case is: Project rows through the visible Projects, and a
-- job-failure notice with no Project through the Organization. It is sent or dropped once and never
-- deleted.
ALTER TABLE "notifications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "notifications" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "notifications_select" ON "notifications" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "notifications_insert" ON "notifications" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "notifications_update" ON "notifications" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "notifications" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (sent_at, dropped_at, drop_reason, provider_message_id) ON "notifications" TO ofrecord_app;--> statement-breakpoint
CREATE FUNCTION notifications_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF OLD.sent_at IS NOT NULL OR OLD.dropped_at IS NOT NULL THEN
    RAISE EXCEPTION 'A notice is sent or dropped once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER notifications_guard_update BEFORE UPDATE ON "notifications" FOR EACH ROW EXECUTE FUNCTION notifications_guard_update();--> statement-breakpoint
CREATE TRIGGER notifications_set_updated_at BEFORE UPDATE ON "notifications" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
-- A notice carries its Assignment's scope, or its Case's; a job-failure notice with neither passes.
CREATE TRIGGER notifications_owner_scope BEFORE INSERT OR UPDATE ON "notifications" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('assignment_id', 'assignments', 'assignment', 'case_id', 'cases', 'case');--> statement-breakpoint

-- 2. An emailed link belongs to its Assignment's Project: a Member reads and writes the links of
-- the Projects it can see. Before any Actor is bound, a link is found by its own hash alone. It is
-- used once and revoked once; only those two columns change. The worker reads and deletes expired
-- links across Organizations; nothing else deletes one.
CREATE TRIGGER magic_links_owner_scope BEFORE INSERT OR UPDATE ON "magic_links" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('assignment_id', 'assignments', 'assignment');--> statement-breakpoint
REVOKE UPDATE ON "magic_links" FROM ofrecord_app;--> statement-breakpoint
GRANT UPDATE (used_at, revoked_at) ON "magic_links" TO ofrecord_app;--> statement-breakpoint
GRANT DELETE ON "magic_links" TO ofrecord_app;--> statement-breakpoint
DROP POLICY "magic_links_select" ON "magic_links";--> statement-breakpoint
DROP POLICY "magic_links_insert" ON "magic_links";--> statement-breakpoint
DROP POLICY "magic_links_update" ON "magic_links";--> statement-breakpoint
CREATE POLICY "magic_links_select" ON "magic_links" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]) OR (app_actor_id() IS NULL AND token_hash = NULLIF(current_setting('app.magic_link_hash', true), '')) OR (app_is_worker() AND expires_at < now()));--> statement-breakpoint
CREATE POLICY "magic_links_insert" ON "magic_links" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "magic_links_update" ON "magic_links" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "magic_links_delete" ON "magic_links" FOR DELETE USING (app_is_worker() AND expires_at < now());--> statement-breakpoint
CREATE FUNCTION magic_links_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF OLD.used_at IS NOT NULL AND NEW.used_at IS DISTINCT FROM OLD.used_at THEN
    RAISE EXCEPTION 'A used link stays used.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'A revoked link stays revoked.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.used_at IS NULL AND NEW.used_at IS NOT NULL AND (OLD.revoked_at IS NOT NULL OR NEW.used_at > OLD.expires_at) THEN
    RAISE EXCEPTION 'A revoked or expired link cannot be used.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER magic_links_guard_update BEFORE UPDATE ON "magic_links" FOR EACH ROW EXECUTE FUNCTION magic_links_guard_update();--> statement-breakpoint

-- 3. A DELETE that reads columns must also pass the read policy, so the worker must see expired rows to purge them.
DROP POLICY "sessions_select" ON "sessions";--> statement-breakpoint
CREATE POLICY "sessions_select" ON "sessions" FOR SELECT USING (organization_id = session_organization_id() OR (app_actor_id() IS NULL AND token_hash = NULLIF(current_setting('app.session_token_hash', true), '')) OR (app_is_worker() AND expires_at < now()));--> statement-breakpoint

-- The same for stored responses: the worker's sweep must see an expired row to delete it.
DROP POLICY "idempotency_keys_select" ON "idempotency_keys";--> statement-breakpoint
CREATE POLICY "idempotency_keys_select" ON "idempotency_keys" FOR SELECT USING (organization_id = session_organization_id() OR (app_is_worker() AND expires_at < now()));
