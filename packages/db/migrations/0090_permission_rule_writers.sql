-- Permission rules and modes are written only at a layer their writer manages (ADR 0013, section 9;
-- docs/tenancy-and-authorization.md): the Organization's with org.manage, a Project's with
-- project.manage, a person's by them. The service checks first; these policies are the defence in
-- depth the wave 5 review found missing (DB1). Policies rendered by
-- `pnpm --filter @ofrecord/db render permission_rules permission_modes`.

-- `holds_organization_permission` is migration 0088's (wave 5 fix F4), the one definition: whether
-- the session's Actor holds `permission` Organization-wide, through an active Member's grant in
-- force with no Project, or is the Organization's System Actor.
GRANT EXECUTE ON FUNCTION holds_organization_permission(text) TO ofrecord_app;--> statement-breakpoint
DROP POLICY "permission_rules_insert" ON "permission_rules";--> statement-breakpoint
DROP POLICY "permission_modes_insert" ON "permission_modes";--> statement-breakpoint
DROP POLICY "permission_modes_update" ON "permission_modes";--> statement-breakpoint
DROP POLICY "permission_modes_delete" ON "permission_modes";--> statement-breakpoint
CREATE POLICY "permission_rules_insert" ON "permission_rules" FOR INSERT WITH CHECK (((layer = 'person' AND owner_actor_id = (SELECT app_actor_id())) OR (layer = 'project' AND project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) OR (layer = 'organization' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "permission_modes_insert" ON "permission_modes" FOR INSERT WITH CHECK (((layer = 'person' AND owner_actor_id = (SELECT app_actor_id())) OR (layer = 'project' AND project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) OR (layer = 'organization' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "permission_modes_update" ON "permission_modes" FOR UPDATE USING (((layer = 'person' AND owner_actor_id = (SELECT app_actor_id())) OR (layer = 'project' AND project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) OR (layer = 'organization' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (((layer = 'person' AND owner_actor_id = (SELECT app_actor_id())) OR (layer = 'project' AND project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) OR (layer = 'organization' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "permission_modes_delete" ON "permission_modes" FOR DELETE USING (((layer = 'person' AND owner_actor_id = (SELECT app_actor_id())) OR (layer = 'project' AND project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) OR (layer = 'organization' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
