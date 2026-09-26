-- Policies, grants, and triggers for sessions (work package 6). docs/tenancy-and-authorization.md
-- (settings that serve pages with no session yet) and docs/security.md are the specification.

-- 1. A request finds its own session by the hash of the token it carries, before an Actor is bound;
-- once bound, an Organization reads and writes its own sessions and no other's. The worker's
-- maintenance deletes expired sessions across Organizations; nothing else deletes one.
ALTER TABLE "sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "sessions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "sessions_select" ON "sessions" FOR SELECT USING (organization_id = session_organization_id() OR (app_actor_id() IS NULL AND token_hash = NULLIF(current_setting('app.session_token_hash', true), '')));--> statement-breakpoint
CREATE POLICY "sessions_insert" ON "sessions" FOR INSERT WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "sessions_update" ON "sessions" FOR UPDATE USING (organization_id = session_organization_id()) WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "sessions_delete" ON "sessions" FOR DELETE USING (app_is_worker() AND expires_at < now());--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "sessions" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (last_seen_at, revoked_at) ON "sessions" TO ofrecord_app;--> statement-breakpoint

-- 2. A session is touched forward and revoked once; nothing brings a revoked session back.
CREATE FUNCTION sessions_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF NEW.last_seen_at < OLD.last_seen_at THEN
    RAISE EXCEPTION 'A session is not seen earlier than before.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'A revoked session stays revoked.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER sessions_guard_update BEFORE UPDATE ON "sessions" FOR EACH ROW EXECUTE FUNCTION sessions_guard_update();--> statement-breakpoint
CREATE TRIGGER sessions_set_updated_at BEFORE UPDATE ON "sessions" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
