-- Exporting a list as CSV is a permission of its own, `project.export` (owner, 27 October;
-- DECISIONS.md). Every Role that reads a Project holds it, so no one loses export the day it ships,
-- and an administrator may take it from a Role (`update-role`). A built-in Role's permissions are
-- written once, so each existing Role that reads gains it here, once, as 0044 added project.override.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "roles"
   SET permissions = array_append(permissions, 'project.export')
 WHERE 'project.read' = ANY(permissions) AND NOT 'project.export' = ANY(permissions);--> statement-breakpoint
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- A Role's permissions are changed by whoever manages its Organization (grants.ts and
-- policies.ts, roles), and the application changes only what an administrator may switch.
CREATE POLICY "roles_update" ON "roles" FOR UPDATE USING (organization_id = (SELECT session_organization_id()) AND (SELECT holds_organization_permission('org.manage'))) WITH CHECK (organization_id = (SELECT session_organization_id()) AND (SELECT holds_organization_permission('org.manage')));--> statement-breakpoint
GRANT UPDATE (permissions) ON "roles" TO ofrecord_app;--> statement-breakpoint
-- The permissions an administrator may switch on a Role: `project.export` alone, and none of the
-- built-in Admin Role's, which holds every permission. Any other change is refused.
CREATE FUNCTION guard_role_update() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $fn$
BEGIN
  IF current_user <> 'ofrecord_app' OR NEW.permissions IS NOT DISTINCT FROM OLD.permissions THEN
    RETURN NEW;
  END IF;
  IF OLD.is_builtin AND OLD.name = 'Admin' THEN
    RAISE EXCEPTION 'the Admin role holds every permission' USING ERRCODE = '23514';
  END IF;
  IF ARRAY(SELECT DISTINCT p FROM unnest(NEW.permissions) p WHERE p <> 'project.export' ORDER BY p)
     IS DISTINCT FROM
     ARRAY(SELECT DISTINCT p FROM unnest(OLD.permissions) p WHERE p <> 'project.export' ORDER BY p) THEN
    RAISE EXCEPTION 'only project.export is switched on a role' USING ERRCODE = '23514';
  END IF;
  -- Each permission once, and exporting only where the Role reads (review N1).
  IF cardinality(NEW.permissions) <> (SELECT count(DISTINCT p) FROM unnest(NEW.permissions) p) THEN
    RAISE EXCEPTION 'a role holds each permission once' USING ERRCODE = '23514';
  END IF;
  IF 'project.export' = ANY(NEW.permissions) AND NOT 'project.read' = ANY(NEW.permissions) THEN
    RAISE EXCEPTION 'a role exports only where it reads' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER roles_guard_update BEFORE UPDATE ON "roles" FOR EACH ROW EXECUTE FUNCTION guard_role_update();
--> statement-breakpoint
-- Who may make a Role or a grant, beside the service's own checks (owner, 28 October; review N11):
-- a Role by whoever manages the Organization, or by whoever manages its definitions when the Role
-- administers and manages nothing, as a template's do; a grant anywhere by whoever manages
-- members, and in a Project by its administrator, of a Role with no organization permission. The
-- System holds every organization permission (`holds_organization_permission`).
DROP POLICY "roles_insert" ON "roles";--> statement-breakpoint
CREATE POLICY "roles_insert" ON "roles" FOR INSERT WITH CHECK (((SELECT holds_organization_permission('org.manage')) OR ((SELECT holds_organization_permission('org.definitions.manage')) AND array_to_string(permissions, ' ') !~ '(^| )(org[.][^ ]*|[^ ]*[.]manage)( |$)')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "role_grants_insert" ON "role_grants";--> statement-breakpoint
CREATE POLICY "role_grants_insert" ON "role_grants" FOR INSERT WITH CHECK (((SELECT holds_organization_permission('org.members.manage')) OR (project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[]) AND role_id = ANY(ARRAY(SELECT r.id FROM roles r WHERE array_to_string(r.permissions, ' ') !~ '(^| )org[.]')))) AND (organization_id = (SELECT session_organization_id())));
