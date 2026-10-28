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
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER roles_guard_update BEFORE UPDATE ON "roles" FOR EACH ROW EXECUTE FUNCTION guard_role_update();
