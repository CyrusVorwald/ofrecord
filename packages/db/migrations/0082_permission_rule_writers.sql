-- Permission rules and modes are written only at a layer their writer manages (ADR 0013, section 9;
-- docs/tenancy-and-authorization.md): the Organization's with org.manage, a Project's with
-- project.manage, a person's by them. The service checks first; these policies are the defence in
-- depth the wave 5 review found missing (DB1). Policies rendered by
-- `pnpm --filter @ofrecord/db render permission_rules permission_modes`.

-- Whether the session's Actor holds `permission` Organization-wide, through an active Member's
-- grant in force with no Project, as the service reads it (packages/service, permissions.ts); the
-- System Actor holds every permission, as in `permitted_project_ids` (migration 0012).
-- PL/pgSQL, planned once per connection, as `permitted_project_ids` is (migration 0073).
CREATE OR REPLACE FUNCTION holds_organization_permission(permission text) RETURNS boolean
  LANGUAGE plpgsql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN session_organization_id() IS NOT NULL AND (
      EXISTS (
        SELECT 1
          FROM role_grants rg
          JOIN members m ON m.id = rg.member_id
          JOIN roles r ON r.id = rg.role_id
         WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
           AND rg.project_id IS NULL AND permission = ANY(r.permissions)
           AND rg.organization_id = session_organization_id())
      OR EXISTS (SELECT 1 FROM actors a WHERE a.id = app_actor_id() AND a.kind = 'system'));
  END $fn$;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION holds_organization_permission(text) TO ofrecord_app;--> statement-breakpoint
DROP POLICY "permission_rules_insert" ON "permission_rules";--> statement-breakpoint
DROP POLICY "permission_modes_insert" ON "permission_modes";--> statement-breakpoint
DROP POLICY "permission_modes_update" ON "permission_modes";--> statement-breakpoint
DROP POLICY "permission_modes_delete" ON "permission_modes";--> statement-breakpoint
CREATE POLICY "permission_rules_insert" ON "permission_rules" FOR INSERT WITH CHECK (((layer = 'person' AND owner_actor_id = (SELECT app_actor_id())) OR (layer = 'project' AND project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) OR (layer = 'organization' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "permission_modes_insert" ON "permission_modes" FOR INSERT WITH CHECK (((layer = 'person' AND owner_actor_id = (SELECT app_actor_id())) OR (layer = 'project' AND project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) OR (layer = 'organization' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "permission_modes_update" ON "permission_modes" FOR UPDATE USING (((layer = 'person' AND owner_actor_id = (SELECT app_actor_id())) OR (layer = 'project' AND project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) OR (layer = 'organization' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (((layer = 'person' AND owner_actor_id = (SELECT app_actor_id())) OR (layer = 'project' AND project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) OR (layer = 'organization' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "permission_modes_delete" ON "permission_modes" FOR DELETE USING (((layer = 'person' AND owner_actor_id = (SELECT app_actor_id())) OR (layer = 'project' AND project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) OR (layer = 'organization' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
