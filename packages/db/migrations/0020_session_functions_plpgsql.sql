-- The session functions in PL/pgSQL, with the same bodies, rights, and settings. A SQL function with
-- a SET clause is never inlined, and PostgreSQL plans its body again on every call, so each policy
-- paid a millisecond or more per statement for each function it wraps; PL/pgSQL plans a body once
-- per connection. docs/tenancy-and-authorization.md, Row-level security, is the specification.
CREATE OR REPLACE FUNCTION app_actor_id() RETURNS uuid
  LANGUAGE plpgsql STABLE PARALLEL SAFE SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN NULLIF(current_setting('app.actor_id', true), '')::uuid; END $fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_organization_id() RETURNS uuid
  LANGUAGE plpgsql STABLE PARALLEL SAFE SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN NULLIF(current_setting('app.organization_id', true), '')::uuid; END $fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_is_worker() RETURNS boolean
  LANGUAGE plpgsql STABLE PARALLEL SAFE SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN current_setting('app.worker', true) = 'on'; END $fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION session_organization_id() RETURNS uuid
  LANGUAGE plpgsql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN (
    SELECT a.organization_id
      FROM actors a
     WHERE a.id = app_actor_id()
       AND a.organization_id = app_organization_id()
       AND a.disabled_at IS NULL
  ); END $fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION visible_organization_ids() RETURNS uuid[]
  LANGUAGE plpgsql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN ARRAY(
      SELECT session_organization_id() WHERE session_organization_id() IS NOT NULL
      UNION
      SELECT rg.organization_id
        FROM role_grants rg
        JOIN members m ON m.id = rg.member_id
       WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
         AND session_organization_id() IS NOT NULL
  ); END $fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION visible_project_ids() RETURNS uuid[]
  LANGUAGE plpgsql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN ARRAY(
      SELECT rg.project_id
        FROM role_grants rg
        JOIN members m ON m.id = rg.member_id
       WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
         AND rg.project_id IS NOT NULL AND session_organization_id() IS NOT NULL
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id IN (
         SELECT rg.organization_id
           FROM role_grants rg
           JOIN members m ON m.id = rg.member_id
          WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
            AND rg.project_id IS NULL AND session_organization_id() IS NOT NULL)
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id = session_organization_id()
         AND EXISTS (SELECT 1 FROM actors a WHERE a.id = app_actor_id() AND a.kind = 'system')
  ); END $fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION permitted_project_ids(permission text) RETURNS uuid[]
  LANGUAGE plpgsql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN ARRAY(
      SELECT rg.project_id
        FROM role_grants rg
        JOIN members m ON m.id = rg.member_id
        JOIN roles r ON r.id = rg.role_id
       WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
         AND rg.project_id IS NOT NULL AND permission = ANY(r.permissions)
         AND session_organization_id() IS NOT NULL
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id IN (
         SELECT rg.organization_id
           FROM role_grants rg
           JOIN members m ON m.id = rg.member_id
           JOIN roles r ON r.id = rg.role_id
          WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
            AND rg.project_id IS NULL AND permission = ANY(r.permissions)
            AND session_organization_id() IS NOT NULL)
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id = session_organization_id()
         AND EXISTS (SELECT 1 FROM actors a WHERE a.id = app_actor_id() AND a.kind = 'system')
  ); END $fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION own_case_ids() RETURNS uuid[]
  LANGUAGE plpgsql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN ARRAY(SELECT p.case_id FROM case_participants p WHERE p.actor_id = (SELECT app_actor_id())); END $fn$;
