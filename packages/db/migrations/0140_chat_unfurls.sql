-- A pasted case link finds its Organization before a session is bound (wave 7, CMP-7; review N2):
-- two records functions answer only ids, the Organization that added a chat tenant's workspace and
-- the Members whose live identity is one account, each scoping its own read by settings it sets
-- and clears, through policies for the records role alone. The application's own policies on the
-- two tables are unchanged.
CREATE POLICY "chat_workspaces_records_select" ON "chat_workspaces" FOR SELECT TO ofrecord_records USING (revoked_at IS NULL AND platform = NULLIF(current_setting('app.records_chat_platform', true), '') AND tenant_id = NULLIF(current_setting('app.records_chat_tenant', true), ''));--> statement-breakpoint
CREATE POLICY "chat_identities_records_select" ON "chat_identities" FOR SELECT TO ofrecord_records USING (revoked_at IS NULL AND platform = NULLIF(current_setting('app.records_chat_platform', true), '') AND tenant_id = NULLIF(current_setting('app.records_chat_tenant', true), '') AND user_id = NULLIF(current_setting('app.records_chat_user', true), ''));--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO ofrecord_records;--> statement-breakpoint
SET ROLE ofrecord_records;--> statement-breakpoint
CREATE OR REPLACE FUNCTION chat_workspace_organization(p_platform text, p_tenant text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
DECLARE
  found uuid;
BEGIN
  PERFORM set_config('app.records_chat_platform', coalesce(p_platform, ''), true);
  PERFORM set_config('app.records_chat_tenant', coalesce(p_tenant, ''), true);
  SELECT w.organization_id INTO found FROM chat_workspaces w
   WHERE w.platform = p_platform AND w.tenant_id = p_tenant AND w.revoked_at IS NULL;
  PERFORM set_config('app.records_chat_platform', '', true);
  PERFORM set_config('app.records_chat_tenant', '', true);
  RETURN found;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION chat_account_members(p_platform text, p_tenant text, p_user text)
  RETURNS TABLE (organization_id uuid, actor_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
BEGIN
  PERFORM set_config('app.records_chat_platform', coalesce(p_platform, ''), true);
  PERFORM set_config('app.records_chat_tenant', coalesce(p_tenant, ''), true);
  PERFORM set_config('app.records_chat_user', coalesce(p_user, ''), true);
  RETURN QUERY
    SELECT i.organization_id, i.actor_id FROM chat_identities i
     WHERE i.platform = p_platform AND i.tenant_id = p_tenant AND i.user_id = p_user AND i.revoked_at IS NULL
     ORDER BY i.created_at, i.id;
  PERFORM set_config('app.records_chat_platform', '', true);
  PERFORM set_config('app.records_chat_tenant', '', true);
  PERFORM set_config('app.records_chat_user', '', true);
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION chat_workspace_organization(text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION chat_workspace_organization(text, text) TO ofrecord_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION chat_account_members(text, text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION chat_account_members(text, text, text) TO ofrecord_app;--> statement-breakpoint
RESET ROLE;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM ofrecord_records;
