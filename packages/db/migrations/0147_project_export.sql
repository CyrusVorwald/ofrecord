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
CREATE TRIGGER roles_guard_update BEFORE UPDATE ON "roles" FOR EACH ROW EXECUTE FUNCTION guard_role_update();--> statement-breakpoint
-- A Role, made or changed, holds each permission once, and exports only where it reads (review N1
-- and R3-5), so no such Role can be made. A caller who may make no Role is left to the insert
-- policy's refusal, so they are told they may not, not what is wrong with the Role (R4-4).
CREATE FUNCTION guard_role_shape() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $fn$
BEGIN
  IF current_user <> 'ofrecord_app'
     OR TG_OP = 'INSERT' AND NOT (holds_organization_permission('org.manage')
                                  OR holds_organization_permission('org.definitions.manage')) THEN
    RETURN NEW;
  END IF;
  IF cardinality(NEW.permissions) <> (SELECT count(DISTINCT p) FROM unnest(NEW.permissions) p) THEN
    RAISE EXCEPTION 'a role holds each permission once' USING ERRCODE = '23514';
  END IF;
  IF 'project.export' = ANY(NEW.permissions) AND NOT 'project.read' = ANY(NEW.permissions) THEN
    RAISE EXCEPTION 'a role exports only where it reads' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER roles_guard_shape BEFORE INSERT OR UPDATE OF permissions ON "roles" FOR EACH ROW EXECUTE FUNCTION guard_role_shape();
--> statement-breakpoint
-- Who may make a Role or a grant, beside the service's own checks (owner, 28 October; review N11):
-- a Role by whoever manages the Organization, or by whoever manages its definitions when the Role
-- administers and manages nothing, as a template's do; a grant anywhere by whoever manages
-- members, and in a Project by its administrator, of a Role with no organization permission. The
-- System holds every organization permission (`holds_organization_permission`).
DROP POLICY "roles_insert" ON "roles";--> statement-breakpoint
CREATE POLICY "roles_insert" ON "roles" FOR INSERT WITH CHECK (((SELECT holds_organization_permission('org.manage')) OR ((SELECT holds_organization_permission('org.definitions.manage')) AND permissions <@ ARRAY['project.read', 'project.cases.read_all', 'project.write', 'project.assignments.complete', 'project.export']::text[])) AND (NOT is_builtin OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "role_grants_insert" ON "role_grants";--> statement-breakpoint
CREATE POLICY "role_grants_insert" ON "role_grants" FOR INSERT WITH CHECK (((SELECT holds_organization_permission('org.members.manage')) OR (project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[]) AND role_id = ANY(ARRAY(SELECT r.id FROM roles r WHERE array_to_string(r.permissions, ' ') !~ '(^| )org[.]')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
-- The other ways to a grant, held by the database too (review R2-5): a grant is revoked only by
-- whoever may make it; another member's sign-in and status are changed only by whoever manages
-- members, by trigger, the row staying lockable by whoever grants in a project; the join role is set only by whoever manages the Organization, and never to a role
-- that administers or manages; and no change leaves the Organization without an active member
-- who manages members.
DROP POLICY IF EXISTS "role_grants_update" ON "role_grants";--> statement-breakpoint
CREATE POLICY "role_grants_update" ON "role_grants" FOR UPDATE USING (((SELECT holds_organization_permission('org.members.manage')) OR (project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[]) AND role_id = ANY(ARRAY(SELECT r.id FROM roles r WHERE array_to_string(r.permissions, ' ') !~ '(^| )org[.]')))) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (((SELECT holds_organization_permission('org.members.manage')) OR (project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[]) AND role_id = ANY(ARRAY(SELECT r.id FROM roles r WHERE array_to_string(r.permissions, ' ') !~ '(^| )org[.]')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE FUNCTION guard_member_update() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $fn$
BEGIN
  IF current_user <> 'ofrecord_app' THEN
    RETURN NEW;
  END IF;
  -- A Member's own preferences are theirs alone to change, whoever else manages them (review R3-4).
  IF OLD.actor_id IS DISTINCT FROM app_actor_id()
     AND (NEW.theme, NEW.time_zone, NEW.time_zone_chosen, NEW.time_format, NEW.single_key_shortcuts,
          NEW.work_seen_at, NEW.home_view, NEW.home_view_target_id)
         IS DISTINCT FROM
         (OLD.theme, OLD.time_zone, OLD.time_zone_chosen, OLD.time_format, OLD.single_key_shortcuts,
          OLD.work_seen_at, OLD.home_view, OLD.home_view_target_id) THEN
    RAISE EXCEPTION 'only the member changes their own preferences' USING ERRCODE = '42501';
  END IF;
  IF (NEW.idp_issuer, NEW.idp_subject, NEW.status) IS NOT DISTINCT FROM (OLD.idp_issuer, OLD.idp_subject, OLD.status)
     OR holds_organization_permission('org.members.manage') THEN
    RETURN NEW;
  END IF;
  -- A Member's first sign-in takes their own invitation, and nothing else of theirs moves.
  IF OLD.actor_id = app_actor_id() AND OLD.status = 'invited' AND NEW.status = 'active' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'only whoever manages members changes how a member signs in or stands' USING ERRCODE = '42501';
END
$fn$;--> statement-breakpoint
CREATE TRIGGER members_guard_update BEFORE UPDATE ON "members" FOR EACH ROW EXECUTE FUNCTION guard_member_update();--> statement-breakpoint
CREATE FUNCTION guard_join_role() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $fn$
BEGIN
  IF current_user <> 'ofrecord_app' OR NEW.join_role_id IS NOT DISTINCT FROM OLD.join_role_id
     OR NEW.join_role_id IS NULL AND holds_organization_permission('org.manage') THEN
    RETURN NEW;
  END IF;
  IF NOT holds_organization_permission('org.manage') THEN
    RAISE EXCEPTION 'only whoever manages the organization sets its join role' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM roles r WHERE r.id = NEW.join_role_id
              AND array_to_string(r.permissions, ' ') ~ '(^| )(org[.][^ ]*|[^ ]*[.]manage)( |$)') THEN
    RAISE EXCEPTION 'people who join are never granted a role that administers or manages' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER organization_settings_guard_join_role BEFORE UPDATE ON "organization_settings" FOR EACH ROW EXECUTE FUNCTION guard_join_role();--> statement-breakpoint
CREATE FUNCTION keep_an_administrator() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $fn$
DECLARE
  member uuid;
  grant_id uuid;
BEGIN
  IF current_user <> 'ofrecord_app' THEN
    RETURN NULL;
  END IF;
  IF TG_TABLE_NAME = 'members' THEN
    member := NEW.id;
  ELSE
    member := (to_jsonb(NEW) ->> 'member_id')::uuid;
    grant_id := NEW.id;
  END IF;
  -- Only a change that took away an active member's organization-wide right to manage members.
  IF NOT EXISTS (SELECT 1 FROM role_grants g JOIN roles r ON r.id = g.role_id
                  WHERE g.member_id = member AND g.project_id IS NULL
                    AND (g.revoked_at IS NULL OR g.id = grant_id)
                    AND 'org.members.manage' = ANY(r.permissions)) THEN
    RETURN NULL;
  END IF;
  -- The service's own lock, so two sessions taking away the last two managers cannot both read the
  -- other's as still there (review R3-1); a service transaction already holds it, and it is re-entrant.
  PERFORM pg_advisory_xact_lock(hashtextextended('administrators:' || NEW.organization_id::text, 0));
  IF NOT EXISTS (SELECT 1 FROM role_grants g JOIN roles r ON r.id = g.role_id JOIN members m ON m.id = g.member_id
                  WHERE g.organization_id = NEW.organization_id AND g.project_id IS NULL AND g.revoked_at IS NULL
                    AND m.status = 'active' AND 'org.members.manage' = ANY(r.permissions)) THEN
    RAISE EXCEPTION 'this would leave no active member who can manage members' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER role_grants_keep_an_administrator AFTER UPDATE OF revoked_at ON "role_grants" FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL) EXECUTE FUNCTION keep_an_administrator();--> statement-breakpoint
CREATE TRIGGER members_keep_an_administrator AFTER UPDATE OF status ON "members" FOR EACH ROW WHEN (OLD.status = 'active' AND NEW.status <> 'active') EXECUTE FUNCTION keep_an_administrator();--> statement-breakpoint
-- A Member, and a Member's Actor, are made only by whoever manages members across the
-- Organization, or by the System: signing up, joining by domain, and the invitations a Project's
-- administrator asks it to make (review R3-4).
DROP POLICY "members_insert" ON "members";--> statement-breakpoint
CREATE POLICY "members_insert" ON "members" FOR INSERT WITH CHECK ((SELECT holds_organization_permission('org.members.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "actors_insert" ON "actors";--> statement-breakpoint
CREATE POLICY "actors_insert" ON "actors" FOR INSERT WITH CHECK (organization_id = (SELECT app_organization_id()) AND (organization_id = (SELECT session_organization_id()) OR (id = (SELECT app_actor_id()) AND id = (SELECT system_actor_id FROM organizations WHERE id = (SELECT app_organization_id())))) AND (kind <> 'member' OR (SELECT holds_organization_permission('org.members.manage'))));
