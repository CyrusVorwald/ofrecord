DROP INDEX "chat_workspaces_live_unique";--> statement-breakpoint
ALTER TABLE "chat_workspaces" ADD COLUMN "state_nonce" text;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_workspaces_live_unique" ON "chat_workspaces" USING btree ("platform","tenant_id") WHERE "chat_workspaces"."revoked_at" is null;--> statement-breakpoint
ALTER TABLE "chat_workspaces" ADD CONSTRAINT "chat_workspaces_state_nonce_unique" UNIQUE("state_nonce");--> statement-breakpoint
-- Wave 5 fixes (static review C-1, X-N9, chat_identities): a chat workspace is claimed across every
-- Organization, an Add to Slack state works once, and a chat account is read by its owner, an
-- administrator, and the System alone. `holds_organization_permission` is the database's own check
-- that the session's Actor holds a permission across its Organization, or is its System Actor.
CREATE OR REPLACE FUNCTION holds_organization_permission(permission text) RETURNS boolean
  LANGUAGE plpgsql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN session_organization_id() IS NOT NULL AND (
      EXISTS (
        SELECT 1
          FROM role_grants rg
          JOIN members m ON m.id = rg.member_id AND m.organization_id = rg.organization_id
          JOIN roles r ON r.id = rg.role_id AND r.organization_id = rg.organization_id
         WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
           AND rg.project_id IS NULL AND rg.organization_id = session_organization_id()
           AND permission = ANY(r.permissions))
      OR EXISTS (
        SELECT 1 FROM actors a
         WHERE a.id = app_actor_id() AND a.kind = 'system' AND a.organization_id = session_organization_id())
  ); END $fn$;--> statement-breakpoint
DROP POLICY "chat_identities_select" ON "chat_identities";--> statement-breakpoint
DROP POLICY "chat_identities_insert" ON "chat_identities";--> statement-breakpoint
DROP POLICY "chat_identities_update" ON "chat_identities";--> statement-breakpoint
CREATE POLICY "chat_identities_select" ON "chat_identities" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage')) OR (SELECT app_is_worker())) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "chat_identities_insert" ON "chat_identities" FOR INSERT WITH CHECK ((actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "chat_identities_update" ON "chat_identities" FOR UPDATE USING ((actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage')) OR (SELECT app_is_worker())) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage')) OR (SELECT app_is_worker())) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
GRANT UPDATE (state_nonce) ON "chat_workspaces" TO ofrecord_app;
