-- The session functions every policy reads (docs/tenancy-and-authorization.md, Row-level security).
-- Each reads the session's settings, or the grant tables under their own policies in the same
-- snapshot as the data, with invoker rights. Declared source of the baseline's security file
-- (`pnpm --filter @ofrecord/db render --all`); the catalog test holds the migrations to it.

-- The session functions in PL/pgSQL, with the same bodies, rights, and settings. A SQL function with
-- a SET clause is never inlined, and PostgreSQL plans its body again on every call, so each policy
-- paid a millisecond or more per statement for each function it wraps; PL/pgSQL plans a body once
-- per connection. docs/tenancy-and-authorization.md, Row-level security, is the specification.
CREATE OR REPLACE FUNCTION public.app_actor_id()
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN NULLIF(current_setting('app.actor_id', true), '')::uuid; END $function$;
GRANT EXECUTE ON FUNCTION app_actor_id() TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.app_organization_id()
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN NULLIF(current_setting('app.organization_id', true), '')::uuid; END $function$;
GRANT EXECUTE ON FUNCTION app_organization_id() TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.app_is_worker()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN current_setting('app.worker', true) = 'on'; END $function$;
GRANT EXECUTE ON FUNCTION app_is_worker() TO ofrecord_app;

-- A participant's own Actor binds no home Organization (docs/tenancy-and-authorization.md, Row-level
-- security): every policy but those of organizations and actors keys on this function, so a session
-- bound to one reads and writes nothing. The same PL/pgSQL form as `app_organization_id`.
CREATE OR REPLACE FUNCTION public.session_organization_id()
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN (
    SELECT a.organization_id
      FROM actors a
     WHERE a.id = app_actor_id()
       AND a.organization_id = app_organization_id()
       AND a.disabled_at IS NULL
       AND a.kind <> 'external_participant'
  ); END $function$;
GRANT EXECUTE ON FUNCTION session_organization_id() TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.visible_organization_ids()
 RETURNS uuid[]
 LANGUAGE plpgsql
 STABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN ARRAY(
      SELECT session_organization_id() WHERE session_organization_id() IS NOT NULL
      UNION
      SELECT rg.organization_id
        FROM role_grants rg
        JOIN members m ON m.id = rg.member_id
       WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
         AND session_organization_id() IS NOT NULL
  ); END $function$;
GRANT EXECUTE ON FUNCTION visible_organization_ids() TO ofrecord_app;

-- The visibility functions read an enabled App Actor's grants beside the Check Actor's, so row-level
-- security reads an App as it reads anyone: it sees only the Projects it was installed in.
CREATE OR REPLACE FUNCTION public.visible_project_ids()
 RETURNS uuid[]
 LANGUAGE plpgsql
 STABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN ARRAY(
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
      SELECT ag.project_id
        FROM actor_grants ag
        JOIN actors a ON a.id = ag.actor_id
         AND (a.kind = 'check' OR (a.kind = 'app' AND a.disabled_at IS NULL))
       WHERE ag.actor_id = app_actor_id() AND ag.revoked_at IS NULL
         AND session_organization_id() IS NOT NULL
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id = session_organization_id()
         AND EXISTS (SELECT 1 FROM actors a WHERE a.id = app_actor_id() AND a.kind = 'system')
  ); END $function$;
GRANT EXECUTE ON FUNCTION visible_project_ids() TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.permitted_project_ids(permission text)
 RETURNS uuid[]
 LANGUAGE plpgsql
 STABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN ARRAY(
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
      SELECT ag.project_id
        FROM actor_grants ag
        JOIN actors a ON a.id = ag.actor_id
         AND (a.kind = 'check' OR (a.kind = 'app' AND a.disabled_at IS NULL))
       WHERE ag.actor_id = app_actor_id() AND ag.revoked_at IS NULL
         AND ag.permission = permitted_project_ids.permission AND session_organization_id() IS NOT NULL
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id = session_organization_id()
         AND EXISTS (SELECT 1 FROM actors a WHERE a.id = app_actor_id() AND a.kind = 'system')
  ); END $function$;
GRANT EXECUTE ON FUNCTION permitted_project_ids(text) TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.own_case_ids()
 RETURNS uuid[]
 LANGUAGE plpgsql
 STABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN ARRAY(SELECT p.case_id FROM case_participants p WHERE p.actor_id = (SELECT app_actor_id())); END $function$;
GRANT EXECUTE ON FUNCTION own_case_ids() TO ofrecord_app;

-- The subjects of a kind of event the session reads (ADR 0011; policies.ts, eventSubjectRules): an
-- event read through its subject's own row asks this once per statement, with the caller's rights,
-- not SECURITY DEFINER, so each subject's own policy decides. Reading the subject's table in the
-- events policy itself put that table's whole policy into every read of the events, ten or more
-- steps of its plan for each kind (explain.test.ts, its ceiling); here a kind is one. A
-- Transcript's subject is a Meeting the session reads and attends as a Member (ADR 0018, section
-- 7). A kind with no branch raises case_not_found. The policy hashes the ids, so a large
-- Organization's are held in memory for the statement, a few MB for 100,000.
CREATE OR REPLACE FUNCTION public.event_subject_ids(subject_kind text)
 RETURNS uuid[]
 LANGUAGE plpgsql
 STABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN
  CASE subject_kind
    WHEN 'document' THEN RETURN ARRAY(SELECT id FROM documents);
    WHEN 'document_version' THEN RETURN ARRAY(SELECT id FROM document_versions);
    WHEN 'record' THEN RETURN ARRAY(SELECT id FROM records);
    WHEN 'comment' THEN RETURN ARRAY(SELECT id FROM comments);
    WHEN 'draft' THEN RETURN ARRAY(SELECT id FROM drafts);
    WHEN 'meeting' THEN RETURN ARRAY(SELECT id FROM meetings);
    WHEN 'transcript' THEN RETURN ARRAY(
      SELECT a.meeting_id FROM meeting_attendees a
       WHERE a.actor_id = (SELECT app_actor_id()) AND a.kind = 'member'
         AND a.meeting_id IN (SELECT id FROM meetings));
    WHEN 'export' THEN RETURN ARRAY(SELECT id FROM exports);
    WHEN 'import' THEN RETURN ARRAY(SELECT id FROM import_jobs);
  END CASE;
END $function$;
GRANT EXECUTE ON FUNCTION event_subject_ids(text) TO ofrecord_app;

-- Wave 5 fixes (static review C-1, X-N9, chat_identities): a chat workspace is claimed across every
-- Organization, an Add to Slack state works once, and a chat account is read by its owner, an
-- administrator, and the System alone. `member_holds_organization_permission` is the database's own
-- check that the session's Member holds a permission across its Organization, by a Role granted with
-- no Project; `holds_organization_permission` is that, or the session is its System Actor. Every
-- policy that asks who holds an Organization permission calls one of the two (policies.test.ts).
CREATE OR REPLACE FUNCTION public.member_holds_organization_permission(permission text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN session_organization_id() IS NOT NULL AND EXISTS (
        SELECT 1
          FROM role_grants rg
          JOIN members m ON m.id = rg.member_id AND m.organization_id = rg.organization_id
          JOIN roles r ON r.id = rg.role_id AND r.organization_id = rg.organization_id
         WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
           AND rg.project_id IS NULL AND rg.organization_id = session_organization_id()
           AND permission = ANY(r.permissions)); END $function$;
GRANT EXECUTE ON FUNCTION member_holds_organization_permission(text) TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.holds_organization_permission(permission text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN member_holds_organization_permission(permission) OR (
      session_organization_id() IS NOT NULL AND EXISTS (
        SELECT 1 FROM actors a
         WHERE a.id = app_actor_id() AND a.kind = 'system' AND a.organization_id = session_organization_id())
  ); END $function$;
GRANT EXECUTE ON FUNCTION holds_organization_permission(text) TO ofrecord_app;
