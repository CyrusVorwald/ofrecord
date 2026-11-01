-- Table rules Drizzle cannot express, so they live here rather than in src/schema.
--
-- Foreign keys that are deferred, so an Organization and its System Actor, or a command and the rows
-- it creates, are written in one transaction with ids minted up front. drizzle-orm cannot declare a
-- deferrable key.
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_created_by_actor_id_fk" FOREIGN KEY (id, created_by_actor_id) REFERENCES "actors"(organization_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_system_actor_id_fk" FOREIGN KEY (id, system_actor_id) REFERENCES "actors"(organization_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE "actors" ADD CONSTRAINT "actors_created_by_actor_id_fk" FOREIGN KEY (organization_id, created_by_actor_id) REFERENCES "actors"(organization_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_case_requirement_id_fk" FOREIGN KEY (organization_id, case_requirement_id) REFERENCES "case_requirements"(organization_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_attribute_value_id_fk" FOREIGN KEY (organization_id, attribute_value_id) REFERENCES "attribute_values"(organization_id, id) DEFERRABLE INITIALLY DEFERRED;

-- One grant in force per Member, Role and Project, an Organization-wide grant (no Project) included:
-- NULLS NOT DISTINCT on a partial unique index, which Drizzle's index builder cannot say.
CREATE UNIQUE INDEX "role_grants_member_id_role_id_project_id_unique" ON "role_grants" USING btree ("member_id", "role_id", "project_id") NULLS NOT DISTINCT WHERE "revoked_at" IS NULL;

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

-- Guards: the generic owner-scope, frozen-columns, append-only, set-once and updated_at trigger
-- functions the renderer calls (policies.ts, renderTriggers), then each table's own rule triggers (src/triggers.ts declares
-- where each fires). Declared source of the baseline's security file; the catalog test holds the
-- migrations to it.

-- A row's scope equals its owner's (docs/data-model.md, Denormalized scope).
CREATE OR REPLACE FUNCTION public.enforce_owner_scope()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  -- Arguments come in fours: the column naming the owner, the owner's table, a label for messages, and
  -- `same` or `or_organization`. Every non-null owner column is checked: the row's organization_id and
  -- project_id must equal the owner's, but for an `or_organization` owner in no Project, whose
  -- Organization's every Project may name it; and the Case and the Record the row copies must be the
  -- owner's, where the owner carries one too.
  -- The owner is read under the session's own policies, so an owner the session cannot see is not found.
  i int := 0;
  owner_id uuid;
  owner_row jsonb;
  this_row jsonb;
  copied text;
BEGIN
  WHILE i < TG_NARGS LOOP
    EXECUTE format('SELECT ($1).%I', TG_ARGV[i]) INTO owner_id USING NEW;
    IF owner_id IS NOT NULL THEN
      EXECUTE format('SELECT to_jsonb(o) FROM %I o WHERE id = $1', TG_ARGV[i + 1])
        INTO owner_row USING owner_id;
      IF owner_row IS NULL THEN
        RAISE EXCEPTION 'The % this row belongs to cannot be found.', TG_ARGV[i + 2] USING ERRCODE = 'foreign_key_violation';
      END IF;
      IF NEW.organization_id IS DISTINCT FROM (owner_row ->> 'organization_id')::uuid
         OR (NEW.project_id IS DISTINCT FROM (owner_row ->> 'project_id')::uuid
             AND NOT (TG_ARGV[i + 3] = 'or_organization' AND owner_row ->> 'project_id' IS NULL)) THEN
        RAISE EXCEPTION 'This row must be in the same organization and project as its %.', TG_ARGV[i + 2] USING ERRCODE = 'check_violation';
      END IF;
      this_row := COALESCE(this_row, to_jsonb(NEW));
      FOREACH copied IN ARRAY ARRAY['case_id', 'record_id'] LOOP
        IF this_row ->> copied IS DISTINCT FROM owner_row ->> copied
           AND this_row ->> copied IS NOT NULL AND owner_row ->> copied IS NOT NULL THEN
          RAISE EXCEPTION 'This row must be about the same % as its %.', replace(copied, '_id', ''), TG_ARGV[i + 2] USING ERRCODE = 'check_violation';
        END IF;
      END LOOP;
    END IF;
    i := i + 4;
  END LOOP;
  RETURN NEW;
END
$function$;

-- A BEFORE trigger sees a stored generated column as null in NEW, so the frozen-columns guard leaves
-- generated columns out; nothing can write one.
CREATE OR REPLACE FUNCTION public.guard_frozen_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  -- With no arguments TG_ARGV is null, which would hide every change.
  granted text[] := COALESCE(TG_ARGV, '{}')
    || ARRAY(SELECT attname::text FROM pg_attribute WHERE attrelid = TG_RELID AND attgenerated = 's');
BEGIN
  IF (to_jsonb(NEW) - granted) IS DISTINCT FROM (to_jsonb(OLD) - granted) THEN
    IF TG_NARGS = 0 THEN
      RAISE EXCEPTION 'A row of % cannot change.', TG_TABLE_NAME USING ERRCODE = 'check_violation';
    END IF;
    RAISE EXCEPTION 'Only % can change on a row of %.', array_to_string(TG_ARGV, ', '), TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

-- An append-only table's rows are never changed or removed, by any role, the owner included: only by
-- dropping or disabling this guard, a schema change the database's log shows. The records role is
-- spared, the one role that disposes and redacts the record, and only where its grants allow.
CREATE OR REPLACE FUNCTION public.guard_append_only()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF current_user = 'ofrecord_records' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  RAISE EXCEPTION 'A row of % is never changed or removed.', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END
$function$;

-- A column grants.ts names `setOnce` is set once and kept: once it holds a value, no role, the owner
-- included, changes or clears it. A revocation, an end, or a link stays as it was first written.
CREATE OR REPLACE FUNCTION public.guard_set_once()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  before jsonb := to_jsonb(OLD);
  after jsonb := to_jsonb(NEW);
  col text;
BEGIN
  FOREACH col IN ARRAY TG_ARGV LOOP
    IF jsonb_typeof(before -> col) <> 'null' AND (after -> col) IS DISTINCT FROM (before -> col) THEN
      RAISE EXCEPTION '% is set once on a row of %.', col, TG_TABLE_NAME USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END
$function$;

-- A Record's last change is on one clock, the values' (C28): the touch the values' trigger makes
-- keeps its instant, and an archive takes the instant it was archived at, the Undo's, as
-- its values' closes are stamped. Whatever a statement writes to `updated_at` itself is ignored,
-- as on every table, which otherwise takes now().
CREATE OR REPLACE FUNCTION public.set_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_TABLE_NAME = 'records' AND pg_trigger_depth() > 1
     AND NEW.updated_at IS DISTINCT FROM OLD.updated_at THEN
    RETURN NEW;
  END IF;
  -- Nested, so a table with no `archived_at` never plans the expression that reads it.
  IF TG_TABLE_NAME = 'records' THEN
    IF NEW.archived_at IS NOT NULL AND NEW.archived_at IS DISTINCT FROM OLD.archived_at THEN
      NEW.updated_at := NEW.archived_at;
      RETURN NEW;
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.access_codes_guard_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actors a WHERE a.id = NEW.actor_id AND a.kind = 'external_participant') THEN
    RAISE EXCEPTION 'An access code is an external participant''s.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

-- A wrong try only counts up, a lock and a replacement are set once and stay.
CREATE OR REPLACE FUNCTION public.access_codes_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.failed_attempts < OLD.failed_attempts THEN
    RAISE EXCEPTION 'An access code''s wrong tries only count up.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.locked_at IS NOT NULL AND NEW.locked_at IS DISTINCT FROM OLD.locked_at THEN
    RAISE EXCEPTION 'A locked access code stays locked.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.replaced_at IS NOT NULL AND NEW.replaced_at IS DISTINCT FROM OLD.replaced_at THEN
    RAISE EXCEPTION 'A replaced access code stays replaced.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.actor_grants_guard_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actors a WHERE a.id = NEW.actor_id AND a.kind IN ('check', 'app')) THEN
    RAISE EXCEPTION 'An actor grant binds the Check Actor or an App Actor alone.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.actor_grants_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  -- Revoking is its one change; guard_set_once keeps it revoked.
  IF NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'A grant is revoked once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.attribute_values_check_scope()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  -- The first row of the statement, in the order it wrote them, that the row triggers refused: its
  -- owner first (the record when it names one, else the case), then on insert its Attribute. Every
  -- read is under the session's own policies, so an owner or an Attribute it cannot see is not found.
  problem text;
BEGIN
  SELECT p INTO problem FROM (
    SELECT n.at, CASE
      WHEN n.record_id IS NOT NULL AND r.id IS NULL THEN 'record:missing'
      WHEN n.record_id IS NOT NULL AND (n.organization_id IS DISTINCT FROM r.organization_id
                                         OR n.project_id IS DISTINCT FROM r.project_id) THEN 'record:scope'
      WHEN n.record_id IS NULL AND n.case_id IS NOT NULL AND c.id IS NULL THEN 'case:missing'
      WHEN n.record_id IS NULL AND n.case_id IS NOT NULL AND (n.organization_id IS DISTINCT FROM c.organization_id
                                         OR n.project_id IS DISTINCT FROM c.project_id) THEN 'case:scope'
      WHEN TG_OP = 'INSERT' AND a.id IS NULL THEN 'attribute:missing'
      WHEN TG_OP = 'INSERT' AND n.enforced_unique IS DISTINCT FROM a.is_unique THEN 'attribute:unique'
    END AS p
      FROM (SELECT v.*, row_number() OVER () AS at FROM new_values v) n
      LEFT JOIN records r ON r.id = n.record_id
      LEFT JOIN cases c ON n.record_id IS NULL AND c.id = n.case_id
      LEFT JOIN attributes a ON TG_OP = 'INSERT' AND a.id = n.attribute_id
  ) found WHERE p IS NOT NULL ORDER BY at LIMIT 1;
  CASE problem
    WHEN 'record:missing' THEN
      RAISE EXCEPTION 'The record this row belongs to cannot be found.' USING ERRCODE = 'foreign_key_violation';
    WHEN 'record:scope' THEN
      RAISE EXCEPTION 'This row must be in the same organization and project as its record.' USING ERRCODE = 'check_violation';
    WHEN 'case:missing' THEN
      RAISE EXCEPTION 'The case this row belongs to cannot be found.' USING ERRCODE = 'foreign_key_violation';
    WHEN 'case:scope' THEN
      RAISE EXCEPTION 'This row must be in the same organization and project as its case.' USING ERRCODE = 'check_violation';
    WHEN 'attribute:missing' THEN
      RAISE EXCEPTION 'The attribute for this value cannot be found.' USING ERRCODE = 'foreign_key_violation';
    WHEN 'attribute:unique' THEN
      RAISE EXCEPTION 'A value must be unique exactly when its attribute is.' USING ERRCODE = 'check_violation';
    ELSE
      NULL;
  END CASE;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION attribute_values_check_scope() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.attribute_values_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.enforced_unique IS DISTINCT FROM OLD.enforced_unique THEN
    -- Only the uniqueness trigger on attributes reaches here; the application role has no grant on this column.
    IF NEW.active_until IS DISTINCT FROM OLD.active_until THEN
      RAISE EXCEPTION 'A value cannot be changed. Set a new value instead.' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.active_until IS NOT NULL THEN
    RAISE EXCEPTION 'A value that has been closed cannot change.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.active_until IS NULL THEN
    RAISE EXCEPTION 'A value can only be closed once.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.active_until < NEW.active_from THEN
    RAISE EXCEPTION 'A value cannot close before it started.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.audit_packages_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.status <> 'queued' THEN
    RAISE EXCEPTION 'A finished audit package cannot be changed.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status NOT IN ('ready', 'failed') THEN
    RAISE EXCEPTION 'An audit package is finished once, as ready or failed.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.case_reads_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.read_through < OLD.read_through
     AND COALESCE(current_setting('ofrecord.read_marker_back', true), '') <> 'on' THEN
    RAISE EXCEPTION 'A read marker only moves forward.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

-- A run joins its Case once, from null; the frozen-columns guard holds every other column.
CREATE OR REPLACE FUNCTION public.check_runs_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.case_id IS NOT NULL OR NEW.case_id IS NULL THEN
    RAISE EXCEPTION 'A check run joins a case once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.comments_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.deleted_at IS NOT NULL OR NEW.deleted_at IS NULL OR NEW.deleted_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'A comment cannot be edited. It can be deleted once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.decisions_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.superseded_by_history_id IS NOT NULL OR NEW.superseded_by_history_id IS NULL THEN
    RAISE EXCEPTION 'A decision cannot be changed. It can be superseded once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.delegations_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  -- Revoking is its one change; guard_set_once keeps it revoked, and a CHECK keeps it after the start.
  IF NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'A delegation is revoked once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.document_versions_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.ready_at IS DISTINCT FROM OLD.ready_at
     AND (OLD.ready_at IS NOT NULL OR NEW.ready_at IS NULL OR OLD.status <> 'processed' OR NEW.status <> 'ready') THEN
    RAISE EXCEPTION 'A version is ready once.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.source_changed_at IS DISTINCT FROM OLD.source_changed_at THEN
    IF OLD.source_changed_at IS NOT NULL THEN
      RAISE EXCEPTION 'A change at the source is recorded once.' USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW.status, NEW.failure_reason) IS NOT DISTINCT FROM (OLD.status, OLD.failure_reason) THEN
      RETURN NEW;
    END IF;
  END IF;
  IF NOT (
       (OLD.status = 'received' AND NEW.status IN ('processed', 'failed'))
    OR (OLD.status = 'processed' AND NEW.status IN ('ready', 'failed'))
  ) THEN
    RAISE EXCEPTION 'Status can only move forward.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

-- A resolved Draft never changes again (static review A9), not who resolved it, when, through which
-- channel, or why it was discarded, but for one: a discard is undone while it is held (wave 7, eow-c
-- C8), its Draft back to open as it was, its resolution alone cleared, before its outcome is
-- written. The service holds the window (`UNDO_HOLD_MS`); the database holds that a Draft whose
-- discard is counted is never open again. Whole rows are compared, so a column granted later is held
-- without a list to keep.
CREATE OR REPLACE FUNCTION public.drafts_lifecycle()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  resolution text[] := '{status,discard_reason,resolved_at,resolved_by_actor_id,updated_at}';
BEGIN
  IF OLD.status = 'discarded' AND NEW.status = 'open'
     AND (to_jsonb(NEW) - resolution) = (to_jsonb(OLD) - resolution)
     AND NEW.discard_reason IS NULL AND NEW.resolved_at IS NULL AND NEW.resolved_by_actor_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM draft_outcomes o WHERE o.draft_id = OLD.id) THEN
    RETURN NEW;
  END IF;
  IF OLD.status <> 'open' AND (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
    RAISE EXCEPTION 'A % draft does not change.', OLD.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.external_participants_guard_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actors a WHERE a.id = NEW.actor_id AND a.organization_id = NEW.organization_id
                    AND a.kind = 'external_participant') THEN
    RAISE EXCEPTION 'An external participant is an actor of kind external_participant.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM records r JOIN objects o ON o.id = r.object_id
                  WHERE r.id = NEW.party_record_id AND r.organization_id = NEW.organization_id
                    AND o.slug = 'party' AND o.is_builtin AND o.project_id IS NULL) THEN
    RAISE EXCEPTION 'An external participant is invited for a record of the party object.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

-- What each kind of Actor may have changed by the app: a member renames themselves and is never
-- disabled here; an outside participant or an App is disabled and brought back, never renamed.
CREATE OR REPLACE FUNCTION public.guard_actor_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF current_user <> 'ofrecord_app' THEN
    RETURN NEW;
  END IF;
  IF NEW.kind = 'member' AND NEW.disabled_at IS DISTINCT FROM OLD.disabled_at THEN
    RAISE EXCEPTION 'a member''s actor is not disabled' USING ERRCODE = '42501';
  END IF;
  IF NEW.kind <> 'member' AND NEW.display_name IS DISTINCT FROM OLD.display_name THEN
    RAISE EXCEPTION 'only a member renames their own actor' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.guard_join_role()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.guard_member_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
$function$;

-- A Project is renamed and archived only by whoever manages it, and its next case number taken only by
-- whoever may start a Case there; the System passes both (db C-4, service H-1). Every write that
-- names a Project locks its row, and Postgres applies the update policy to a lock, so the policy
-- stays at the home Organization and the columns are checked here.
CREATE OR REPLACE FUNCTION public.guard_project_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF current_user <> 'ofrecord_app' THEN
    RETURN NEW;
  END IF;
  IF (NEW.name, NEW.archived_at) IS DISTINCT FROM (OLD.name, OLD.archived_at)
     AND NOT NEW.id = ANY(permitted_project_ids('project.manage')) THEN
    RAISE EXCEPTION 'only whoever manages the project renames or archives it' USING ERRCODE = '42501';
  END IF;
  IF NEW.next_case_number IS DISTINCT FROM OLD.next_case_number
     AND NOT NEW.id = ANY(permitted_project_ids('project.write')) THEN
    RAISE EXCEPTION 'only whoever may start a case in the project numbers it' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$function$;

-- A Role, made or changed, holds each permission once, and exports only where it reads (review N1
-- and R3-5), so no such Role can be made. A caller who may make no Role is left to the insert
-- policy's refusal, so they are told they may not, not what is wrong with the Role (R4-4).
CREATE OR REPLACE FUNCTION public.guard_role_shape()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
$function$;

-- The permissions an administrator may switch on a Role: `project.export` alone, and none of the
-- built-in Admin Role's, which holds every permission. Any other change is refused.
CREATE OR REPLACE FUNCTION public.guard_role_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.idempotency_keys_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.state <> 'in_flight' OR NEW.state <> 'completed' THEN
    RAISE EXCEPTION 'A stored response is completed once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.jobs_key_only_cleared()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.key IS NOT NULL AND NEW.key IS DISTINCT FROM OLD.key THEN
    RAISE EXCEPTION 'A job''s key is only ever cleared.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.keep_an_administrator()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
$function$;

-- A link is used only while live; guard_set_once keeps it opened, used and revoked once each.
CREATE OR REPLACE FUNCTION public.magic_links_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.used_at IS NULL AND NEW.used_at IS NOT NULL AND (OLD.revoked_at IS NOT NULL OR NEW.used_at > OLD.expires_at) THEN
    RAISE EXCEPTION 'A revoked or expired link cannot be used.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.notifications_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.sent_at IS NOT NULL OR OLD.dropped_at IS NOT NULL THEN
    RAISE EXCEPTION 'A notice is sent or dropped once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

-- An upload is confirmed once and read once; only a new case's upload not yet added is kept longer.
CREATE OR REPLACE FUNCTION public.pending_uploads_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at
     AND (OLD.confirmed_at IS NOT NULL OR NEW.confirmed_at IS NULL) THEN
    RAISE EXCEPTION 'An upload is confirmed once.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.read_at IS NOT NULL AND (NEW.read_at, NEW.sha256, NEW.read_size, NEW.read_text)
     IS DISTINCT FROM (OLD.read_at, OLD.sha256, OLD.read_size, OLD.read_text) THEN
    RAISE EXCEPTION 'An upload is read once.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.expires_at IS DISTINCT FROM OLD.expires_at
     AND (OLD.purpose IS DISTINCT FROM 'intake' OR OLD.confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Only an upload a new case''s form holds is kept longer.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

-- eow-c backfill end
-- Only an import's Undo archives a Record, once, and only one that import made (review S9),
-- now read by the Record's own `import_id`: one key lookup a Record, however large the import.
CREATE OR REPLACE FUNCTION public.records_guard_archive()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  -- The application's role is held to an import's Undo; the owner, staging rows, is not.
  IF NEW.archived_at IS NOT DISTINCT FROM OLD.archived_at OR current_user <> 'ofrecord_app' THEN
    RETURN NEW;
  END IF;
  IF OLD.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'An archived record stays archived.' USING ERRCODE = 'check_violation';
  END IF;
  -- The import named when the Record was made, which no one changes after (eow-c review 5).
  IF OLD.import_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM import_jobs j
     WHERE j.id = OLD.import_id AND j.organization_id = OLD.organization_id
       AND j.object_id = OLD.object_id AND j.status = 'applied'
  ) THEN
    RAISE EXCEPTION 'Only an import''s Undo archives a record, and only one the import created.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

-- A Record names the import that made it only as that import is applied (eow-c review 5): by the
-- import's own importer, while it is a draft, into its own Object. So no other write names an import
-- on a Record it then has an Undo archive; the application may never change the column after.
CREATE OR REPLACE FUNCTION public.records_guard_import()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.import_id IS NULL OR current_user <> 'ofrecord_app' THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM import_jobs j
     WHERE j.id = NEW.import_id AND j.organization_id = NEW.organization_id
       AND j.object_id = NEW.object_id AND j.status = 'draft'
       AND j.created_by_actor_id = NEW.created_by_actor_id
  ) THEN
    RAISE EXCEPTION 'A record names only the import that is making it.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.role_grants_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  -- Revoking is its one change; guard_set_once keeps it revoked.
  IF NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'A grant is revoked once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

-- 2. A session is touched forward; guard_set_once keeps a revoked session revoked.
CREATE OR REPLACE FUNCTION public.sessions_guard_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.last_seen_at < OLD.last_seen_at THEN
    RAISE EXCEPTION 'A session is not seen earlier than before.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$function$;

-- Functions that keep derived rows and columns in step with their sources: Case participants, the
-- history's numbering, the assignment notices of a sent card or email, a Record's touch times, and
-- an Attribute's uniqueness. src/triggers.ts declares where each fires. Declared source of the
-- baseline's security file; the catalog test holds the migrations to it.

-- The ids the database mints itself, version 7 as every id is (DECISIONS.md, UUIDv7 is a bounded
-- in-house implementation): the first 48 bits the clock's milliseconds, then version 7 over
-- gen_random_uuid()'s random bits and variant. One copy, called by every function that mints a
-- row's id (quality sweep, db C-15). Every function's search path puts pg_catalog first, so once
-- the floor is Postgres 18 its own uuidv7() answers instead and this one goes.
CREATE OR REPLACE FUNCTION public.uuidv7()
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3) FROM 1 FOR 6), 52, 1), 53, 1), 'hex')::uuid; END $function$;

-- A large import's new rows read with fresh statistics (records-lists R3-N1): the planner reads
-- 5,000 new records with the counts from before them until autovacuum comes, and the search a
-- person makes next times out. Only the tables' owner analyzes them before Postgres 17's MAINTAIN,
-- so this function, the owner's, does that and nothing else, and the application may call it. Its
-- statistics target is its own, never the caller's (records-lists R4-S1); it skips a table being
-- maintained or analyzed in the last minute (R4-N1).
CREATE OR REPLACE FUNCTION public.analyze_record_values()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET default_statistics_target TO '100'
AS $function$
BEGIN
  -- A burst of imports makes one ANALYZE: either table analyzed in the last minute is fresh enough.
  IF EXISTS (SELECT 1 FROM pg_stat_user_tables
              WHERE schemaname = 'public' AND relname IN ('records', 'attribute_values')
                AND greatest(last_analyze, last_autoanalyze) > now() - interval '1 minute') THEN
    RETURN;
  END IF;
  -- Never waits on, nor cancels, a vacuum or analyze already running on either table.
  BEGIN
    LOCK TABLE public.records, public.attribute_values IN SHARE UPDATE EXCLUSIVE MODE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RETURN;
  END;
  ANALYZE public.records, public.attribute_values;
END
$function$;
REVOKE ALL ON FUNCTION analyze_record_values() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION analyze_record_values() TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.assignment_notices_from_chat()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  INSERT INTO assignment_notices (id, organization_id, project_id, case_id, assignment_id, channel, sent_at, created_by_actor_id)
  VALUES (NEW.id, NEW.organization_id, NEW.project_id, NEW.case_id, NEW.assignment_id, NEW.platform, NEW.updated_at, NEW.created_by_actor_id);
  RETURN NULL;
END
$function$;

CREATE OR REPLACE FUNCTION public.assignment_notices_from_email()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  INSERT INTO assignment_notices (id, organization_id, project_id, case_id, assignment_id, channel, sent_at, created_by_actor_id)
  SELECT NEW.id, NEW.organization_id, a.project_id, a.case_id, a.id, 'email', NEW.sent_at, NEW.created_by_actor_id
    FROM assignments a WHERE a.id = NEW.assignment_id;
  RETURN NULL;
END
$function$;

CREATE OR REPLACE FUNCTION public.attributes_apply_uniqueness()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  -- Runs as the owner, who is bound by the same policies under the acting session's settings.
  UPDATE attribute_values
     SET enforced_unique = NEW.is_unique
   WHERE attribute_id = NEW.id AND active_until IS NULL AND enforced_unique IS DISTINCT FROM NEW.is_unique;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION attributes_apply_uniqueness() FROM PUBLIC;

-- The lock order (DECISIONS, the events lock): the history numbering trigger holds its Case
-- FOR NO KEY UPDATE, as a command does, so an event insert under the Organization's events lock,
-- which needs KEY SHARE on the Case it names, never waits on a command waiting for that lock.
-- A notice is written by the System Actor alone (docs/tenancy-and-authorization.md, notifications),
-- rendered by `pnpm --filter @ofrecord/db render notifications`.
CREATE OR REPLACE FUNCTION public.case_history_number()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  last_sequence bigint;
BEGIN
  SELECT version INTO last_sequence FROM cases WHERE id = NEW.case_id FOR NO KEY UPDATE;
  IF last_sequence IS NULL THEN
    RAISE EXCEPTION 'The case this row belongs to cannot be found.' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW.sequence <> last_sequence + 1 THEN
    RAISE EXCEPTION 'History entries must be numbered in order. The next number is %.', last_sequence + 1 USING ERRCODE = 'check_violation';
  END IF;
  UPDATE cases SET version = NEW.sequence WHERE id = NEW.case_id;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION case_history_number() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.case_participants_add()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  participant_case uuid;
  participant uuid;
BEGIN
  EXECUTE format('SELECT ($1).%I, ($1).%I', TG_ARGV[0], TG_ARGV[1]) INTO participant_case, participant USING NEW;
  IF participant IS NOT NULL THEN
    INSERT INTO case_participants (id, organization_id, project_id, case_id, actor_id, created_by_actor_id)
    VALUES (NEW.id, NEW.organization_id, NEW.project_id, participant_case, participant, NEW.created_by_actor_id)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END
$function$;

-- The Member an App filed a Case for reads it as its starter does (wave 5 exploratory X-S8).
-- Its participant row needs an id of its own, since the starter's takes the Case's.
CREATE OR REPLACE FUNCTION public.case_requested_for_add()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.requested_for_actor_id IS NOT NULL THEN
    INSERT INTO case_participants (id, organization_id, project_id, case_id, actor_id, created_by_actor_id)
    VALUES (
      uuidv7(), NEW.organization_id, NEW.project_id, NEW.id, NEW.requested_for_actor_id, NEW.created_by_actor_id)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END
$function$;

-- The Check Actor participates in each Case a run of a Check whose setting in force is `decide`
-- joins, so `own_case_ids()` lets it read the Case it decides on; reading `check_runs` there would
-- recurse through that table's read policy. A `decide` Check sits on a Requirement, so its run has
-- its Case when inserted and the insert is enough. The participant takes the run's id, as every
-- participant takes its row's.
CREATE OR REPLACE FUNCTION public.check_runs_participant()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  INSERT INTO case_participants (id, organization_id, project_id, case_id, actor_id, created_by_actor_id)
  SELECT NEW.id, NEW.organization_id, NEW.project_id, NEW.case_id, a.id, NEW.created_by_actor_id
    FROM actors a
   WHERE a.organization_id = NEW.organization_id AND a.kind = 'check' AND a.disabled_at IS NULL
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$function$;

CREATE OR REPLACE FUNCTION public.records_touch_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM 1 FROM records r
    WHERE r.id IN (SELECT DISTINCT c.record_id FROM changed c WHERE c.record_id IS NOT NULL)
    ORDER BY r.id FOR NO KEY UPDATE;
  UPDATE records r SET updated_at = c.at
    FROM (SELECT record_id, max(GREATEST(active_from, COALESCE(active_until, active_from))) AS at
            FROM changed WHERE record_id IS NOT NULL GROUP BY record_id) c
   WHERE r.id = c.record_id AND r.updated_at < c.at;
  RETURN NULL;
END
$function$;

-- A value closed touches its Record (`records_touch_changed`); an update that only moves
-- the uniqueness flag, as `attributes_apply_uniqueness` does for every current value of an
-- Attribute made unique or not, closes nothing and touches, and locks, no Record. The first version locked
-- every Record holding a value of that Attribute after `update-attribute` had taken the Attribute
-- `FOR UPDATE`, the other order from every writer of values, which locks its Records, then the
-- Attribute's uniqueness `FOR KEY SHARE`, so `update-record` or `update-records` beside it
-- deadlocked (eow-b, part 5's merge). This statement trigger reads the rows before and after, and
-- stamps and locks only the Records whose values' `active_until` changed. Its name sorts after
-- `attribute_values_check_scope_update`, so the check refuses before any Record is touched, as on
-- insert `attribute_values_check_scope` sorts before `attribute_values_touch_record_set`; renaming
-- either would reverse that.
CREATE OR REPLACE FUNCTION public.records_touch_closed()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM 1 FROM records r
    WHERE r.id IN (SELECT DISTINCT c.record_id FROM changed c JOIN before b ON b.id = c.id
                    WHERE c.record_id IS NOT NULL AND c.active_until IS DISTINCT FROM b.active_until)
    ORDER BY r.id FOR NO KEY UPDATE;
  UPDATE records r SET updated_at = c.at
    FROM (SELECT c.record_id, max(GREATEST(c.active_from, COALESCE(c.active_until, c.active_from))) AS at
            FROM changed c JOIN before b ON b.id = c.id
           WHERE c.record_id IS NOT NULL AND c.active_until IS DISTINCT FROM b.active_until
           GROUP BY c.record_id) c
   WHERE r.id = c.record_id AND r.updated_at < c.at;
  RETURN NULL;
END
$function$;

-- The records functions (docs/tenancy-and-authorization.md, The records functions; ADR 0018,
-- section 8). The helpers the owner keeps come first. The rest belong to ofrecord_records, which
-- creates them itself: it may create in the public schema only while it does so, so CREATE is
-- granted around them and revoked after, and the migrating role, a member with SET but without
-- INHERIT, becomes it for that span. Declared source of the baseline's security file; the catalog
-- test holds the migrations to it.

-- The disposal job's two removals, each by the Organization's System Actor alone, each recording
-- what it removed by id and SHA-256 in `disposals`, never the words. An unadded transcript goes
-- whole, unless a hold covers its Meeting or anything cites one of its segments (it was relied on,
-- 36 CFR 1222.12(c)); notes their writer deleted go one by one, each unless held. Answers the
-- disposal's id, or null when nothing went.
-- Placing a hold and every removal of its Organization's material take this lock in turn, so a
-- hold placed while a removal runs either commits first and is seen, or waits for it: the hold wins.
-- A removal holds it to the end of its transaction.
CREATE OR REPLACE FUNCTION public.records_lock(p_organization_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN PERFORM pg_advisory_xact_lock(hashtextextended('ofrecord_holds:' || p_organization_id::text, 0)); END $function$;
REVOKE ALL ON FUNCTION records_lock(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION records_lock(uuid) TO ofrecord_app;
GRANT EXECUTE ON FUNCTION records_lock(uuid) TO ofrecord_records;

-- What placing a hold, or changing where one stands, takes (PR 2's diff review, S1): the records
-- lock, so removals are waited for and wait, and then a lock of placement's own, whole, which
-- what keeps or passes over held words takes shared (`records_lock_shared`). So an edit waits for
-- a hold being placed, and never for a removal or redaction under way, nor for another edit.
CREATE OR REPLACE FUNCTION public.records_lock_placement(p_organization_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM records_lock(p_organization_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('ofrecord_hold_placement:' || p_organization_id::text, 0));
END
$function$;
REVOKE ALL ON FUNCTION records_lock_placement(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION records_lock_placement(uuid) TO ofrecord_app;

-- Placement's lock, shared (quality sweep, db C-3; PR 2's diff review, S1): what passes over or
-- keeps held words before it deletes or changes them, the purge of unsent words and every keeping
-- of earlier words, takes it before it judges the hold, so a hold being placed, which takes it
-- whole, is waited for and seen, while autosaves, purge rows, and removals never wait on one
-- another. A transaction that takes it must not take `records_lock` after it: a placement holding
-- that one and waiting for this one would deadlock against it.
CREATE OR REPLACE FUNCTION public.records_lock_shared(p_organization_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN PERFORM pg_advisory_xact_lock_shared(hashtextextended('ofrecord_hold_placement:' || p_organization_id::text, 0)); END $function$;
REVOKE ALL ON FUNCTION records_lock_shared(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION records_lock_shared(uuid) TO ofrecord_records;

CREATE OR REPLACE FUNCTION public.records_sha256(content text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN encode(sha256(convert_to(content, 'UTF8')), 'hex'); END $function$;

-- The words of an editor's document, every `text` in it, so a note's length is its words', not its markup's.
CREATE OR REPLACE FUNCTION public.records_words(doc jsonb)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN COALESCE((SELECT string_agg(t #>> '{}', ' ') FROM jsonb_path_query(doc, 'strict $.**.text') t), ''); END $function$;

GRANT CREATE ON SCHEMA public TO ofrecord_records;
SET ROLE ofrecord_records;

-- What the Audit package prints of a Case's retention (wave 6, slice F): every hold placed by the
-- instant that may reach the Case's material, each marked with how it applies, and its Meetings'
-- transcripts the disposal job removed. A hold applies to the whole `organization`, by `words`
-- alone (covering matching words anywhere in the Organization), by the `case`, by one of its
-- Meetings (`meeting`: it names the Meeting), by a `shared_meeting` (it names another Case linked
-- to one of its Meetings, so it reaches that Meeting's material, as the hold check's facets give a
-- Meeting every Case it is linked to; owner, 2026-11-01; told apart, PR 2's diff review, N4), by
-- its `context` (it names another Case one of its context items is linked to, as the facets give
-- an item every Case it is linked to; PR 2's diff review, M1), or by a `custodian`: a person who
-- took part in the Case, whose material of it the hold check would reach (an attendee, capturer,
-- or creator of one of its Meetings, the writer of notes on one, of unsent words about it, or of
-- one of its pages' revisions, and the author, adder, or linker of its context, to this Case or
-- any other). Whether a hold's words match anything is not judged here, since it changes with
-- every edit (owner decision 3, 2026-10-31; review ruling 9). holds.test.ts holds the list to the
-- hold check's facets.
CREATE OR REPLACE FUNCTION public.case_retention(p_case_id uuid, p_as_of timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  org uuid;
  met uuid[];
  met_cases uuid[];
  ctx_cases uuid[];
  people uuid[];
  result jsonb;
BEGIN
  SELECT c.organization_id INTO org FROM cases c
   WHERE c.id = p_case_id AND c.organization_id = session_organization_id();
  IF org IS NULL THEN RETURN NULL; END IF;
  met := ARRAY(SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id = p_case_id);
  -- Every Case its Meetings are linked to, this one included.
  met_cases := ARRAY(SELECT DISTINCT mc.case_id FROM meeting_cases mc WHERE mc.meeting_id = ANY(met));
  -- Every Case its context items are linked to, this one included.
  ctx_cases := ARRAY(SELECT DISTINCT cl2.case_id FROM context_links cl
                       JOIN context_links cl2 ON cl2.context_item_id = cl.context_item_id WHERE cl.case_id = p_case_id);
  people := ARRAY(
    SELECT x FROM (
      SELECT a.actor_id AS x FROM meeting_attendees a WHERE a.meeting_id = ANY(met)
      UNION SELECT m.capture_actor_id FROM meetings m WHERE m.id = ANY(met)
      UNION SELECT m.created_by_actor_id FROM meetings m WHERE m.id = ANY(met)
      UNION SELECT n.owner_actor_id FROM personal_notes n WHERE n.meeting_id = ANY(met)
      UNION SELECT u.actor_id FROM unsent_texts u WHERE u.case_id = p_case_id
      UNION SELECT r.created_by_actor_id FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE p.case_id = p_case_id
      UNION SELECT cl2.linked_by_actor_id FROM context_links cl
              JOIN context_links cl2 ON cl2.context_item_id = cl.context_item_id WHERE cl.case_id = p_case_id
      UNION SELECT ci.author_actor_id FROM context_items ci JOIN context_links cl ON cl.context_item_id = ci.id WHERE cl.case_id = p_case_id
      UNION SELECT ci.created_by_actor_id FROM context_items ci JOIN context_links cl ON cl.context_item_id = ci.id WHERE cl.case_id = p_case_id) q
    WHERE x IS NOT NULL);
  SELECT jsonb_build_object(
    'holds', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', h.id, 'name', h.name, 'kind', h.kind, 'reason', h.reason,
               'placed_at', h.created_at, 'placed_by_actor_id', h.created_by_actor_id,
               'released_at', CASE WHEN h.released_at <= p_as_of THEN h.released_at END,
               'released_by_actor_id', CASE WHEN h.released_at <= p_as_of THEN h.released_by_actor_id END,
               'applies', CASE WHEN h.whole_organization THEN 'organization'
                               WHEN hold_spans_organization(h) THEN 'words'
                               WHEN p_case_id = ANY(h.case_ids) THEN 'case'
                               WHEN h.meeting_ids && met THEN 'meeting'
                               WHEN h.case_ids && met_cases THEN 'shared_meeting'
                               WHEN h.case_ids && ctx_cases THEN 'context'
                               ELSE 'custodian' END)
             ORDER BY h.created_at, h.id)
        FROM legal_holds h
       WHERE h.organization_id = org AND h.created_at <= p_as_of
         AND (hold_spans_organization(h) OR p_case_id = ANY(h.case_ids) OR h.meeting_ids && met
              OR h.case_ids && met_cases OR h.case_ids && ctx_cases
              OR h.custodian_actor_ids && people)), '[]'::jsonb),
    'disposals', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', d.id, 'meeting_id', d.meeting_id, 'retention_class', d.retention_class,
               'citation', d.citation, 'count', d.count, 'subject_ids', to_jsonb(d.subject_ids),
               'hashes', to_jsonb(d.hashes), 'ran_at', d.created_at)
             ORDER BY d.created_at, d.id)
        FROM disposals d
       WHERE d.organization_id = org AND d.subject_kind = 'transcript_segments'
         AND d.meeting_id = ANY(met) AND d.created_at <= p_as_of), '[]'::jsonb))
    INTO result;
  RETURN result;
END
$function$;
REVOKE ALL ON FUNCTION case_retention(uuid,timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION case_retention(uuid,timestamp with time zone) TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.chat_account_members(p_platform text, p_tenant text, p_user text)
 RETURNS TABLE(organization_id uuid, actor_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
$function$;
REVOKE ALL ON FUNCTION chat_account_members(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION chat_account_members(text,text,text) TO ofrecord_app;

-- The Organizations holding an OAuth refresh grace past its 30 seconds (runtime R1-7, review N4):
-- their ids alone, to the worker alone, which then clears each in that Organization's own session.
-- The worker reads no grant itself.
CREATE OR REPLACE FUNCTION public.oauth_grace_due()
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT app_is_worker() THEN
    RAISE EXCEPTION 'Only the worker asks which grants'' grace is over.' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT DISTINCT g.organization_id FROM oauth_grants g WHERE g.grace_until < now();
END
$function$;
REVOKE ALL ON FUNCTION oauth_grace_due() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION oauth_grace_due() TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.chat_workspace_organization(p_platform text, p_tenant text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
$function$;
REVOKE ALL ON FUNCTION chat_workspace_organization(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION chat_workspace_organization(text,text) TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.context_items_hold_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.body IS DISTINCT FROM OLD.body OR NEW.title IS DISTINCT FROM OLD.title OR NEW.excerpt IS DISTINCT FROM OLD.excerpt THEN
    PERFORM keep_held_copy('context_item', OLD.id, OLD.organization_id,
      jsonb_build_object('title', OLD.title, 'excerpt', OLD.excerpt, 'body', OLD.body, 'url', OLD.url,
                         'occurred_at', OLD.occurred_at, 'content_hash', OLD.content_hash),
      OLD.updated_at, 0, 0, true);
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.dispose_deleted_notes(p_disposal_id uuid, p_meeting_id uuid, p_before timestamp with time zone, p_class text, p_citation text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  org uuid;
  ids uuid[];
  hashes text[];
BEGIN
  SELECT m.organization_id INTO org FROM meetings m WHERE m.id = p_meeting_id;
  PERFORM records_require_system(org);
  PERFORM records_lock(org);
  SELECT array_agg(n.id ORDER BY n.id), array_agg(records_sha256(n.content::text) ORDER BY n.id)
    INTO ids, hashes FROM personal_notes n
   WHERE n.meeting_id = p_meeting_id AND n.deleted_at IS NOT NULL AND n.deleted_at < p_before
     AND n.added_document_version_id IS NULL AND NOT material_held('personal_notes', n.id);
  IF ids IS NOT NULL THEN
    DELETE FROM personal_notes n WHERE n.id = ANY(ids);
    INSERT INTO disposals (id, organization_id, subject_kind, meeting_id, retention_class, citation, count, subject_ids, hashes, created_by_actor_id)
    VALUES (p_disposal_id, org, 'personal_notes', p_meeting_id, p_class, p_citation, cardinality(ids), ids, hashes, app_actor_id());
  END IF;
  RETURN CASE WHEN ids IS NULL THEN NULL ELSE p_disposal_id END;
END
$function$;
REVOKE ALL ON FUNCTION dispose_deleted_notes(uuid,uuid,timestamp with time zone,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dispose_deleted_notes(uuid,uuid,timestamp with time zone,text,text) TO ofrecord_app;

-- The Meetings the disposal job may have something to remove from (quality sweep, service B-7): an
-- unadded transcript nothing cites, or notes their writer deleted that were never added. When each
-- is due is the engine's rule, from the Meeting's Process version, and the job judges it; this
-- answers only which Meetings to judge, so it opens no transaction for one with nothing left. The
-- Organization's System Actor's alone, as the removals are.
CREATE OR REPLACE FUNCTION public.meetings_due_for_disposal()
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM records_require_system(session_organization_id());
  RETURN QUERY
  SELECT m.id FROM meetings m
   WHERE m.organization_id = session_organization_id()
     AND ((EXISTS (SELECT 1 FROM transcript_segments s WHERE s.meeting_id = m.id)
           AND NOT EXISTS (SELECT 1 FROM text_references r JOIN transcript_segments s ON s.id = r.target_id
                            WHERE r.target_kind = 'transcript_segment' AND s.meeting_id = m.id))
       OR EXISTS (SELECT 1 FROM personal_notes n
                   WHERE n.meeting_id = m.id AND n.deleted_at IS NOT NULL AND n.added_document_version_id IS NULL));
END
$function$;
REVOKE ALL ON FUNCTION meetings_due_for_disposal() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION meetings_due_for_disposal() TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.dispose_transcript(p_disposal_id uuid, p_meeting_id uuid, p_class text, p_citation text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  org uuid;
  ids uuid[];
  hashes text[];
BEGIN
  SELECT m.organization_id INTO org FROM meetings m WHERE m.id = p_meeting_id;
  PERFORM records_require_system(org);
  PERFORM records_lock(org);
  IF material_held('meeting', p_meeting_id) THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM text_references r JOIN transcript_segments s ON s.id = r.target_id
                  WHERE r.target_kind = 'transcript_segment' AND s.meeting_id = p_meeting_id) THEN
    SELECT array_agg(s.id ORDER BY s.sequence), array_agg(records_sha256(s.text) ORDER BY s.sequence)
      INTO ids, hashes FROM transcript_segments s WHERE s.meeting_id = p_meeting_id;
  END IF;
  IF ids IS NOT NULL THEN
    DELETE FROM transcript_segments s WHERE s.meeting_id = p_meeting_id;
    INSERT INTO disposals (id, organization_id, subject_kind, meeting_id, retention_class, citation, count, subject_ids, hashes, created_by_actor_id)
    VALUES (p_disposal_id, org, 'transcript_segments', p_meeting_id, p_class, p_citation, cardinality(ids), ids, hashes, app_actor_id());
  END IF;
  RETURN CASE WHEN ids IS NULL THEN NULL ELSE p_disposal_id END;
END
$function$;
REVOKE ALL ON FUNCTION dispose_transcript(uuid,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dispose_transcript(uuid,uuid,text,text) TO ofrecord_app;

-- Where a hold reaches across its Organization (quality sweep, db C-2): a whole-organization hold,
-- and a hold by words alone, which names no Case, Meeting, or person and so matches its words
-- anywhere. The one statement of that scope, read by the hold check, the export, and a Case's
-- retention record.
CREATE OR REPLACE FUNCTION public.hold_spans_organization(h legal_holds)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN h.whole_organization
      OR (h.search_terms IS NOT NULL AND cardinality(h.case_ids) + cardinality(h.meeting_ids) + cardinality(h.custodian_actor_ids) = 0);
END
$function$;
REVOKE ALL ON FUNCTION hold_spans_organization(legal_holds) FROM PUBLIC;

-- What a hold covers, for its export: the hold check's rule (`hold_ids_covering`) applied once,
-- over the candidates of every kind, rather than called for each (quality sweep, db C-19), so a
-- whole organization's year of transcripts exports within one statement. Each kind's facets are
-- material_facets': a segment's and a note's day is its Meeting's start; a note's person is its
-- writer alone; words are material_text's. holds.test.ts holds the two equal, item by item.
CREATE OR REPLACE FUNCTION public.held_items(p_hold_id uuid)
 RETURNS TABLE(kind text, id uuid, content jsonb, at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  h legal_holds;
  everywhere boolean;
  in_force boolean;
  zone text;
  terms tsquery;
BEGIN
  SELECT * INTO h FROM legal_holds lh WHERE lh.id = p_hold_id;
  IF h.id IS NULL THEN RETURN; END IF;
  everywhere := hold_spans_organization(h);
  in_force := h.released_at IS NULL OR (h.released_at > now() - interval '30 days' AND h.protection_ended_at IS NULL);
  SELECT s.calendar_time_zone INTO zone FROM organization_settings s WHERE s.organization_id = h.organization_id;
  zone := COALESCE(zone, 'UTC');
  IF h.search_terms IS NOT NULL THEN terms := websearch_to_tsquery('english'::regconfig, h.search_terms); END IF;
  RETURN QUERY
  WITH scoped_meetings AS (
    SELECT m.id FROM meetings m
     WHERE m.organization_id = h.organization_id
       AND (everywhere OR m.id = ANY(h.meeting_ids)
         OR m.id IN (SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id = ANY(h.case_ids))
         OR m.id IN (SELECT a.meeting_id FROM meeting_attendees a WHERE a.actor_id = ANY(h.custodian_actor_ids))
         OR m.capture_actor_id = ANY(h.custodian_actor_ids) OR m.created_by_actor_id = ANY(h.custodian_actor_ids))
  ), candidates AS (
    SELECT 'transcript_segment'::text AS kind, s.id,
           jsonb_build_object('meeting_id', s.meeting_id, 'sequence', s.sequence, 'starts_ms', s.starts_ms,
             'ends_ms', s.ends_ms, 'speaker_label', s.speaker_label, 'speaker_actor_id', s.speaker_actor_id,
             'text', s.text, 'redacted_at', s.redacted_at) AS content, s.created_at AS at,
           mt.starts_at AS day_at, s.text AS words
      FROM transcript_segments s JOIN meetings mt ON mt.id = s.meeting_id
     WHERE s.meeting_id IN (SELECT sm.id FROM scoped_meetings sm)
    UNION ALL
    SELECT 'personal_notes', n.id,
           jsonb_build_object('meeting_id', n.meeting_id, 'owner_actor_id', n.owner_actor_id, 'content', n.content,
             'deleted_at', n.deleted_at), n.updated_at,
           mt.starts_at, jsonb_path_query_array(n.content, 'strict $.**.text')::text
      FROM personal_notes n JOIN meetings mt ON mt.id = n.meeting_id
     WHERE n.organization_id = h.organization_id
       AND (everywhere OR n.meeting_id = ANY(h.meeting_ids)
         OR n.meeting_id IN (SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id = ANY(h.case_ids))
         OR n.owner_actor_id = ANY(h.custodian_actor_ids))
    UNION ALL
    SELECT 'unsent_text', u.id,
           jsonb_build_object('actor_id', u.actor_id, 'place', u.place, 'case_id', u.case_id, 'record_id', u.record_id,
             'process_id', u.process_id, 'form_id', u.form_id, 'policy_id', u.policy_id, 'object_id', u.object_id, 'project_id', u.project_id, 'body', u.body), u.updated_at,
           u.updated_at, u.body
      FROM unsent_texts u
     WHERE u.organization_id = h.organization_id
       AND (everywhere OR u.case_id = ANY(h.case_ids) OR u.actor_id = ANY(h.custodian_actor_ids))
    UNION ALL
    SELECT 'context_item', ci.id,
           jsonb_build_object('source', ci.source, 'kind', ci.kind, 'url', ci.url, 'title', ci.title, 'excerpt', ci.excerpt,
             'body', ci.body, 'author_name', ci.author_name, 'occurred_at', ci.occurred_at, 'content_hash', ci.content_hash),
           ci.occurred_at, ci.occurred_at, ci.title || ' ' || coalesce(ci.body, '')
      FROM context_items ci
     WHERE ci.organization_id = h.organization_id
       AND (everywhere OR ci.id IN (SELECT cl.context_item_id FROM context_links cl
                       WHERE cl.case_id = ANY(h.case_ids) OR cl.linked_by_actor_id = ANY(h.custodian_actor_ids))
         OR ci.author_actor_id = ANY(h.custodian_actor_ids) OR ci.created_by_actor_id = ANY(h.custodian_actor_ids))
    UNION ALL
    SELECT 'page_revision', r.id,
           jsonb_build_object('page_id', r.page_id, 'number', r.number, 'content', r.content, 'hash', r.hash), r.created_at,
           r.created_at, jsonb_path_query_array(r.content, 'strict $.**.text')::text
      FROM page_revisions r JOIN pages p ON p.id = r.page_id
     WHERE p.organization_id = h.organization_id
       AND (everywhere OR p.case_id = ANY(h.case_ids) OR p.meeting_id = ANY(h.meeting_ids)
         OR r.created_by_actor_id = ANY(h.custodian_actor_ids))
  ), covered AS (
    SELECT c.kind, c.id, c.content, c.at FROM candidates c
     WHERE in_force
       AND (h.starts_on IS NULL OR (c.day_at AT TIME ZONE zone)::date >= h.starts_on)
       AND (h.ends_on IS NULL OR (c.day_at AT TIME ZONE zone)::date <= h.ends_on)
       AND (terms IS NULL OR to_tsvector('english'::regconfig, coalesce(c.words, '')) @@ terms)
  )
  SELECT c.kind, c.id, c.content, c.at FROM covered c
  UNION ALL
  SELECT 'held_copy', hc.id,
         jsonb_build_object('subject_kind', hc.subject_kind, 'subject_id', hc.subject_id, 'content', hc.content,
           'content_hash', hc.content_hash), hc.created_at
    FROM held_copies hc
   WHERE hc.organization_id = h.organization_id
     AND (p_hold_id = ANY(hc.legal_hold_ids) OR (hc.subject_kind, hc.subject_id) IN (SELECT c.kind, c.id FROM covered c));
END
$function$;
REVOKE ALL ON FUNCTION held_items(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.hold_ids_covering(p_kind text, p_id uuid)
 RETURNS uuid[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  f record;
  zone text;
  day date;
  found uuid[] := '{}';
  words tsvector;
BEGIN
  SELECT * INTO f FROM public.material_facets(p_kind, p_id);
  -- The records role sees only the session's holds, so a session could judge nothing held of an
  -- item it cannot bind to its own Organization: unbound, another Organization's (which a worker's
  -- policy may show), or none it can see. It is refused instead, and nothing it would delete or
  -- change goes (quality sweep, db C-1): no hold seen never means no hold.
  IF public.session_organization_id() IS NULL OR f.organization_id IS DISTINCT FROM public.session_organization_id() THEN
    RAISE EXCEPTION 'A legal hold is judged only in a session of its Organization.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT s.calendar_time_zone INTO zone FROM public.organization_settings s WHERE s.organization_id = f.organization_id;
  day := (f.at AT TIME ZONE COALESCE(zone, 'UTC'))::date;
  -- The item's words, read once and only when a hold of the Organization names terms.
  IF EXISTS (SELECT 1 FROM public.legal_holds h WHERE h.organization_id = f.organization_id AND h.search_terms IS NOT NULL) THEN
    words := to_tsvector('english'::regconfig, public.material_text(p_kind, p_id));
  END IF;
  found := ARRAY(
    SELECT h.id FROM public.legal_holds h
     WHERE h.organization_id = f.organization_id
       AND (h.released_at IS NULL OR (h.released_at > now() - interval '30 days' AND h.protection_ended_at IS NULL))
       AND (public.hold_spans_organization(h) OR h.case_ids && f.case_ids OR h.meeting_ids && f.meeting_ids
            OR h.custodian_actor_ids && f.people)
       AND (h.search_terms IS NULL OR words @@ websearch_to_tsquery('english'::regconfig, h.search_terms))
       AND (h.starts_on IS NULL OR day >= h.starts_on)
       AND (h.ends_on IS NULL OR day <= h.ends_on)
     ORDER BY h.id);
  RETURN found;
END
$function$;
REVOKE ALL ON FUNCTION hold_ids_covering(text,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.keep_held_copy(p_kind text, p_id uuid, p_organization_id uuid, p_content jsonb, p_changed_at timestamp with time zone, p_old_length integer, p_new_length integer, p_always boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  covering uuid[];
BEGIN
  PERFORM records_lock_shared(p_organization_id);
  covering := hold_ids_covering(p_kind, p_id);
  IF cardinality(covering) = 0 THEN RETURN; END IF;
  IF NOT p_always AND p_changed_at > now() - interval '10 minutes' AND p_new_length * 2 >= p_old_length THEN
    RETURN;
  END IF;
  INSERT INTO held_copies (id, organization_id, subject_kind, subject_id, legal_hold_ids, content, content_hash, created_by_actor_id)
  VALUES (uuidv7(), p_organization_id, p_kind, p_id, covering, p_content, records_sha256(p_content::text),
          COALESCE(app_actor_id(), (SELECT o.system_actor_id FROM organizations o WHERE o.id = p_organization_id)));
END
$function$;
REVOKE ALL ON FUNCTION keep_held_copy(text,uuid,uuid,jsonb,timestamp with time zone,integer,integer,boolean) FROM PUBLIC;

-- The records functions, each now without the variable, run as the records role.
CREATE OR REPLACE FUNCTION public.material_facets(p_kind text, p_id uuid, OUT organization_id uuid, OUT case_ids uuid[], OUT meeting_ids uuid[], OUT people uuid[], OUT at timestamp with time zone)
 RETURNS record
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  m uuid;
BEGIN
  case_ids := '{}'; meeting_ids := '{}'; people := '{}';
  <<body>>
  BEGIN
  IF p_kind IN ('meeting', 'transcript_segment', 'personal_notes') THEN
    IF p_kind = 'transcript_segment' THEN
      SELECT s.meeting_id INTO m FROM transcript_segments s WHERE s.id = p_id;
    ELSIF p_kind = 'personal_notes' THEN
      SELECT n.meeting_id, ARRAY[n.owner_actor_id] INTO m, people FROM personal_notes n WHERE n.id = p_id;
    ELSE
      m := p_id;
    END IF;
    SELECT mt.organization_id, mt.starts_at INTO organization_id, at FROM meetings mt WHERE mt.id = m;
    IF organization_id IS NULL THEN EXIT body; END IF;
    meeting_ids := ARRAY[m];
    case_ids := ARRAY(SELECT mc.case_id FROM meeting_cases mc WHERE mc.meeting_id = m);
    IF p_kind <> 'personal_notes' THEN
      people := ARRAY(
        SELECT a.actor_id FROM meeting_attendees a WHERE a.meeting_id = m AND a.actor_id IS NOT NULL
        UNION SELECT mt.capture_actor_id FROM meetings mt WHERE mt.id = m AND mt.capture_actor_id IS NOT NULL
        UNION SELECT mt.created_by_actor_id FROM meetings mt WHERE mt.id = m);
    END IF;
  ELSIF p_kind = 'unsent_text' THEN
    SELECT u.organization_id, CASE WHEN u.case_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[u.case_id] END,
           ARRAY[u.actor_id], u.updated_at
      INTO organization_id, case_ids, people, at
      FROM unsent_texts u WHERE u.id = p_id;
  ELSIF p_kind = 'context_item' THEN
    SELECT ci.organization_id, ci.occurred_at INTO organization_id, at FROM context_items ci WHERE ci.id = p_id;
    case_ids := ARRAY(SELECT DISTINCT cl.case_id FROM context_links cl WHERE cl.context_item_id = p_id);
    people := ARRAY(
      SELECT x FROM (
        SELECT ci.author_actor_id AS x FROM context_items ci WHERE ci.id = p_id
        UNION SELECT ci.created_by_actor_id FROM context_items ci WHERE ci.id = p_id
        UNION SELECT cl.linked_by_actor_id FROM context_links cl WHERE cl.context_item_id = p_id) q
      WHERE x IS NOT NULL);
  ELSIF p_kind = 'page_revision' THEN
    SELECT p.organization_id, ARRAY[p.case_id],
           CASE WHEN p.meeting_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[p.meeting_id] END,
           ARRAY[r.created_by_actor_id], r.created_at
      INTO organization_id, case_ids, meeting_ids, people, at
      FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE r.id = p_id;
  ELSE
    RAISE EXCEPTION 'There is no material of the kind %.', p_kind USING ERRCODE = 'invalid_parameter_value';
  END IF;
  END body;
END
$function$;
REVOKE ALL ON FUNCTION material_facets(text,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.material_held(p_kind text, p_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN cardinality(hold_ids_covering(p_kind, p_id)) > 0; END $function$;
REVOKE ALL ON FUNCTION material_held(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION material_held(text,uuid) TO ofrecord_app;

-- A hold by words (wave 6 fixes; DECISIONS.md, a hold by words is a standing query): the words an
-- item of material holds, read by the records role under its own Organization's policies, so the
-- one hold check (`hold_ids_covering`) matches a hold's terms against the item as it is when it
-- would be deleted or changed, covering what was written after the hold was placed too.
CREATE OR REPLACE FUNCTION public.material_text(p_kind text, p_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  words text;
BEGIN
  IF p_kind = 'transcript_segment' THEN
    SELECT s.text INTO words FROM public.transcript_segments s WHERE s.id = p_id;
  ELSIF p_kind = 'meeting' THEN
    SELECT string_agg(s.text, ' ' ORDER BY s.sequence) INTO words
      FROM public.transcript_segments s WHERE s.meeting_id = p_id;
  ELSIF p_kind = 'personal_notes' THEN
    SELECT jsonb_path_query_array(n.content, 'strict $.**.text')::text INTO words
      FROM public.personal_notes n WHERE n.id = p_id;
  ELSIF p_kind = 'unsent_text' THEN
    SELECT u.body INTO words FROM public.unsent_texts u WHERE u.id = p_id;
  ELSIF p_kind = 'context_item' THEN
    SELECT ci.title || ' ' || coalesce(ci.body, '') INTO words FROM public.context_items ci WHERE ci.id = p_id;
  ELSIF p_kind = 'page_revision' THEN
    SELECT jsonb_path_query_array(r.content, 'strict $.**.text')::text INTO words
      FROM public.page_revisions r WHERE r.id = p_id;
  END IF;
  RETURN coalesce(words, '');
END
$function$;
REVOKE ALL ON FUNCTION material_text(text,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.personal_notes_hold_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN PERFORM records_lock(OLD.organization_id); END IF;
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL AND material_held('personal_notes', OLD.id) THEN
    RAISE EXCEPTION 'A legal hold covers these notes, so they cannot be deleted.' USING ERRCODE = 'OFRHD';
  END IF;
  IF NEW.content IS DISTINCT FROM OLD.content THEN
    PERFORM keep_held_copy('personal_notes', OLD.id, OLD.organization_id, OLD.content, OLD.updated_at,
      length(records_words(OLD.content)), length(records_words(NEW.content)), false);
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.read_held_material(p_hold_id uuid, p_export_id uuid)
 RETURNS TABLE(kind text, id uuid, content jsonb, sha256 text, at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  h record;
  items jsonb;
BEGIN
  IF NOT holds_organization_permission('org.records.manage') OR app_actor_id() IS NULL THEN
    RAISE EXCEPTION 'Only a records officer exports what a hold covers.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT lh.id, lh.released_at INTO h FROM legal_holds lh
   WHERE lh.id = p_hold_id AND lh.organization_id = session_organization_id();
  IF h.id IS NULL THEN
    RAISE EXCEPTION 'That hold was not found.' USING ERRCODE = 'no_data_found';
  END IF;
  IF h.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'This hold was released, so it can no longer be exported.' USING ERRCODE = 'OFRHR';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('kind', i.kind, 'id', i.id, 'content', i.content,
           'sha256', records_sha256(i.content::text), 'at', i.at) ORDER BY i.kind, i.id), '[]'::jsonb)
    INTO items FROM held_items(p_hold_id) i;
  INSERT INTO hold_exports (id, organization_id, legal_hold_id, items, counts, created_by_actor_id)
  SELECT p_export_id, session_organization_id(), p_hold_id,
         COALESCE(jsonb_agg(jsonb_build_object('kind', x->>'kind', 'id', x->>'id', 'sha256', x->>'sha256')), '[]'::jsonb),
         COALESCE((SELECT jsonb_object_agg(g.k, g.n) FROM (
           SELECT y->>'kind' AS k, count(*) AS n FROM jsonb_array_elements(items) y GROUP BY 1) g), '{}'::jsonb),
         app_actor_id()
    FROM jsonb_array_elements(items) x;
  RETURN QUERY SELECT x->>'kind', (x->>'id')::uuid, x->'content', x->>'sha256', (x->>'at')::timestamptz
    FROM jsonb_array_elements(items) x;
END
$function$;
REVOKE ALL ON FUNCTION read_held_material(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_held_material(uuid,uuid) TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.records_require_system(p_organization_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_organization_id IS NULL OR p_organization_id IS DISTINCT FROM session_organization_id()
     OR app_actor_id() IS DISTINCT FROM (SELECT o.system_actor_id FROM organizations o WHERE o.id = p_organization_id) THEN
    RAISE EXCEPTION 'Only the disposal job removes material.' USING ERRCODE = 'insufficient_privilege';
  END IF;
END
$function$;
REVOKE ALL ON FUNCTION records_require_system(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.redact_transcript_segment(p_segment_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  seg record;
BEGIN
  SELECT s.id, s.meeting_id, s.text, s.organization_id INTO seg FROM transcript_segments s
   WHERE s.id = p_segment_id AND s.organization_id = session_organization_id() AND s.redacted_at IS NULL FOR UPDATE;
  IF seg.id IS NULL OR NOT EXISTS (
      SELECT 1 FROM meeting_attendees a WHERE a.meeting_id = seg.meeting_id AND a.actor_id = app_actor_id() AND a.kind = 'member'
      UNION ALL SELECT 1 FROM meetings m WHERE m.id = seg.meeting_id AND m.capture_actor_id = app_actor_id()) THEN
    RAISE EXCEPTION 'That segment was not found.' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM records_lock(seg.organization_id);
  IF material_held('transcript_segment', seg.id) THEN
    RAISE EXCEPTION 'A legal hold covers this transcript, so its words cannot be removed.' USING ERRCODE = 'OFRHD';
  END IF;
  UPDATE transcript_segments SET text = '', redacted_at = now() WHERE id = seg.id;
  RETURN records_sha256(seg.text);
END
$function$;
REVOKE ALL ON FUNCTION redact_transcript_segment(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION redact_transcript_segment(uuid) TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.unsent_texts_hold_delete()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  -- The purge runs per Organization as its System Actor: a row of any other Organization, or any
  -- row in an unbound session, is passed over, since only its own Organization's session judges it.
  IF OLD.organization_id IS DISTINCT FROM session_organization_id() THEN RETURN NULL; END IF;
  PERFORM records_lock_shared(OLD.organization_id);
  IF material_held('unsent_text', OLD.id) THEN RETURN NULL; END IF;
  RETURN OLD;
END
$function$;

CREATE OR REPLACE FUNCTION public.unsent_texts_hold_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.body IS DISTINCT FROM OLD.body AND OLD.body <> '' THEN
    PERFORM keep_held_copy('unsent_text', OLD.id, OLD.organization_id,
      jsonb_build_object('place', OLD.place, 'case_id', OLD.case_id, 'record_id', OLD.record_id,
        'process_id', OLD.process_id, 'form_id', OLD.form_id, 'policy_id', OLD.policy_id, 'object_id', OLD.object_id,
        'project_id', OLD.project_id, 'body', OLD.body),
      OLD.updated_at, length(OLD.body), length(NEW.body), false);
  END IF;
  RETURN NEW;
END
$function$;

-- Who else keeps an unsaved draft of one definition's next version, and when they last changed it,
-- never what it holds: the service asks only once row security shows the caller the definition and
-- they may save its versions.
CREATE OR REPLACE FUNCTION public.version_draft_authors(p_process_id uuid, p_form_id uuid, p_policy_id uuid)
 RETURNS TABLE(actor_id uuid, updated_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN QUERY
  SELECT u.actor_id, u.updated_at FROM unsent_texts u
   WHERE u.organization_id = session_organization_id() AND u.place = 'version' AND u.body <> ''
     AND u.actor_id IS DISTINCT FROM app_actor_id()
     AND num_nonnulls(p_process_id, p_form_id, p_policy_id) = 1
     AND (u.process_id = p_process_id OR u.form_id = p_form_id OR u.policy_id = p_policy_id)
   ORDER BY u.updated_at DESC;
END
$function$;
REVOKE ALL ON FUNCTION version_draft_authors(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION version_draft_authors(uuid,uuid,uuid) TO ofrecord_app;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM ofrecord_records;

-- The Case's context in one shape (ADR 0016, section 1; docs/data-model.md, Context): a connector's
-- items through their ties, a Meeting through meeting_cases, and Evidence whose Version came from a
-- document source, each read under its own table's row policies (security_invoker). Nothing is
-- copied; a Version OfRecord made itself (an upload, a frozen page, added notes or transcript, a
-- platform's summary) is not connected context. Under title_only, an item's excerpt is its linker's
-- alone. A tie to a Case the session cannot read is left out, as is Evidence a newer item superseded.
CREATE VIEW "case_context" WITH (security_invoker = true, security_barrier = true) AS
SELECT ci.id, 'context_item'::text AS origin, ci.organization_id, ci.project_id, cl.case_id,
       ci.source, ci.kind, ci.external_id, ci.url, ci.title,
       CASE WHEN ci.visibility = 'title_only' AND ci.created_by_actor_id IS DISTINCT FROM (SELECT app_actor_id()) THEN NULL ELSE ci.excerpt END AS excerpt,
       ci.author_actor_id, ci.author_name, ci.author_address, ci.author_party_id,
       ci.occurred_at, ci.outside, ci.visibility, ci.gone_at,
       cl.linked_by, cl.rule, cl.linked_by_actor_id, cl.linked_at, cl.confirmed_at, cl.unlinked_at
  FROM context_links cl
  JOIN context_items ci ON ci.organization_id = cl.organization_id AND ci.id = cl.context_item_id
 WHERE cl.case_id IN (SELECT id FROM cases)
UNION ALL
SELECT m.id, 'meeting', m.organization_id, m.project_id, mc.case_id,
       m.source, 'meeting', m.platform_meeting ->> 'online_meeting_id', NULL, m.title, NULL,
       m.created_by_actor_id, COALESCE(a.display_name, 'Someone'), NULL, NULL,
       m.starts_at,
       EXISTS (SELECT 1 FROM meeting_attendees ma WHERE ma.meeting_id = m.id AND ma.kind <> 'member'),
       'case', NULL,
       'person', NULL, mc.created_by_actor_id, mc.created_at, NULL, NULL
  FROM meeting_cases mc
  JOIN meetings m ON m.organization_id = mc.organization_id AND m.id = mc.meeting_id
  LEFT JOIN actors a ON a.organization_id = m.organization_id AND a.id = m.created_by_actor_id
 WHERE m.archived_at IS NULL AND mc.case_id IN (SELECT id FROM cases)
UNION ALL
SELECT e.id, 'evidence', e.organization_id, e.project_id, e.case_id,
       v.source, 'document', v.source_item_id, NULL, d.name, NULL,
       e.created_by_actor_id, COALESCE(a.display_name, 'Someone'), NULL, NULL,
       e.created_at, COALESCE(a.kind = 'external_participant', false),
       'case', NULL,
       'person', NULL, e.created_by_actor_id, e.created_at, NULL, NULL
  FROM evidence e
  JOIN document_versions v ON v.organization_id = e.organization_id AND v.id = e.document_version_id
  JOIN documents d ON d.organization_id = e.organization_id AND d.id = e.document_id
  LEFT JOIN actors a ON a.organization_id = e.organization_id AND a.id = e.created_by_actor_id
 WHERE e.kind = 'document' AND v.source NOT IN ('upload', 'authored', 'notes', 'transcript', 'platform_summary')
   AND NOT EXISTS (SELECT 1 FROM evidence n WHERE n.supersedes_evidence_id = e.id);
GRANT SELECT ON "case_context" TO ofrecord_app;

ALTER TABLE "organizations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organizations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "organizations_select" ON "organizations" FOR SELECT USING (id = (SELECT app_organization_id()) OR (slug = NULLIF(current_setting('app.organization_slug', true), '') AND (SELECT app_actor_id()) IS NULL) OR (SELECT app_is_worker()) OR ((SELECT app_actor_id()) IS NULL AND (SELECT app_organization_id()) IS NULL AND id IN (SELECT organization_id FROM members)));--> statement-breakpoint
CREATE POLICY "organizations_insert" ON "organizations" FOR INSERT WITH CHECK (id = (SELECT app_organization_id()) AND system_actor_id = (SELECT app_actor_id()));--> statement-breakpoint
CREATE POLICY "organizations_update" ON "organizations" FOR UPDATE USING (id = (SELECT session_organization_id()) AND (SELECT holds_organization_permission('org.manage'))) WITH CHECK (id = (SELECT session_organization_id()) AND (SELECT holds_organization_permission('org.manage')));--> statement-breakpoint
REVOKE UPDATE ON "organizations" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "organizations" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (name, short_name) ON "organizations" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "organizations" TO ofrecord_records;--> statement-breakpoint
ALTER TABLE "organization_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organization_settings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "organization_settings_select" ON "organization_settings" FOR SELECT USING (organization_id = ANY((SELECT visible_organization_ids())::uuid[]) OR (SELECT app_is_worker()));--> statement-breakpoint
CREATE POLICY "organization_settings_insert" ON "organization_settings" FOR INSERT WITH CHECK ((SELECT holds_organization_permission('org.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "organization_settings_update" ON "organization_settings" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK ((SELECT holds_organization_permission('org.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "organization_settings_records_select" ON "organization_settings" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "organization_settings" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "organization_settings" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (checks_ceiling, profile_ceiling_seen, calendar_time_zone, calendar_working_days, calendar_holidays, calendar_closed_days, reminder_first_after_days, reminder_every_days, reminder_warn_before_days, reminder_max, meeting_capture, meeting_ai, meeting_capture_rules, meeting_notice_text, meeting_acknowledgement, assistant_enabled, calendar_reading, teams_tenant_id, teams_tenant_claimed_at, teams_tenant_claimed_by_actor_id, teams_tenant_state_nonce, case_mailbox, default_home_view, default_home_view_target_id, join_role_id) ON "organization_settings" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "organization_settings" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER organization_settings_set_updated_at BEFORE UPDATE ON "organization_settings" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "projects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "projects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "projects_select" ON "projects" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "projects_insert" ON "projects" FOR INSERT WITH CHECK ((SELECT holds_organization_permission('org.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "projects_update" ON "projects" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "projects" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "projects" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (next_case_number, name, archived_at) ON "projects" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "projects" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER projects_set_updated_at BEFORE UPDATE ON "projects" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "actors" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "actors" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "actors_select" ON "actors" FOR SELECT USING (organization_id = (SELECT app_organization_id()));--> statement-breakpoint
CREATE POLICY "actors_insert" ON "actors" FOR INSERT WITH CHECK (organization_id = (SELECT app_organization_id()) AND (organization_id = (SELECT session_organization_id()) OR (id = (SELECT app_actor_id()) AND id = (SELECT system_actor_id FROM organizations WHERE id = (SELECT app_organization_id())))) AND (kind <> 'member' OR (SELECT holds_organization_permission('org.members.manage'))));--> statement-breakpoint
CREATE POLICY "actors_update" ON "actors" FOR UPDATE USING ((kind = 'external_participant' OR (kind = 'app' AND (SELECT holds_organization_permission('org.manage'))) OR (kind = 'member' AND id = (SELECT app_actor_id()))) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((kind = 'external_participant' OR (kind = 'app' AND (SELECT holds_organization_permission('org.manage'))) OR (kind = 'member' AND id = (SELECT app_actor_id()))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "actors" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "actors" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (disabled_at, display_name) ON "actors" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "actors" TO ofrecord_records;--> statement-breakpoint
ALTER TABLE "members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "members" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "members_select" ON "members" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND organization_id = (SELECT app_organization_id()) AND idp_issuer = NULLIF(current_setting('app.idp_issuer', true), '') AND idp_subject = NULLIF(current_setting('app.idp_subject', true), '')) OR ((SELECT app_actor_id()) IS NULL AND (SELECT app_organization_id()) IS NULL AND status = 'active' AND idp_issuer = NULLIF(current_setting('app.idp_issuer', true), '') AND idp_subject = NULLIF(current_setting('app.idp_subject', true), '')));--> statement-breakpoint
CREATE POLICY "members_insert" ON "members" FOR INSERT WITH CHECK ((SELECT holds_organization_permission('org.members.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "members_update" ON "members" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "members" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "members" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (idp_issuer, idp_subject, status, time_zone, home_view, home_view_target_id, work_seen_at, single_key_shortcuts, time_format, theme, time_zone_chosen) ON "members" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "members" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER members_set_updated_at BEFORE UPDATE ON "members" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "external_participants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "external_participants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "external_participants_select" ON "external_participants" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "external_participants_insert" ON "external_participants" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "external_participants_update" ON "external_participants" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (((SELECT holds_organization_permission('org.members.manage')) OR EXISTS (SELECT 1 FROM projects p WHERE p.id = ANY((SELECT permitted_project_ids('project.assignments.manage'))::uuid[]) AND p.organization_id = (SELECT session_organization_id()))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "external_participants" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "external_participants" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (email) ON "external_participants" TO ofrecord_app;--> statement-breakpoint
ALTER TABLE "roles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "roles_select" ON "roles" FOR SELECT USING (organization_id = ANY((SELECT visible_organization_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "roles_insert" ON "roles" FOR INSERT WITH CHECK (((SELECT holds_organization_permission('org.manage')) OR ((SELECT holds_organization_permission('org.definitions.manage')) AND permissions <@ ARRAY['project.read', 'project.cases.read_all', 'project.write', 'project.assignments.complete', 'project.export']::text[])) AND (NOT is_builtin OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "roles_update" ON "roles" FOR UPDATE USING (organization_id = (SELECT session_organization_id()) AND (SELECT holds_organization_permission('org.manage'))) WITH CHECK (organization_id = (SELECT session_organization_id()) AND (SELECT holds_organization_permission('org.manage')));--> statement-breakpoint
REVOKE UPDATE ON "roles" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "roles" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (permissions) ON "roles" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "roles" TO ofrecord_records;--> statement-breakpoint
ALTER TABLE "join_domains" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "join_domains" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "join_domains_select" ON "join_domains" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR (SELECT app_is_worker()));--> statement-breakpoint
CREATE POLICY "join_domains_insert" ON "join_domains" FOR INSERT WITH CHECK ((SELECT holds_organization_permission('org.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "join_domains_update" ON "join_domains" FOR UPDATE USING ((SELECT holds_organization_permission('org.manage')) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((SELECT holds_organization_permission('org.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "join_domains_delete" ON "join_domains" FOR DELETE USING ((SELECT holds_organization_permission('org.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "join_domains" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "join_domains" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (verified_by, verified_at) ON "join_domains" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER join_domains_set_updated_at BEFORE UPDATE ON "join_domains" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "role_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "role_grants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "role_grants_select" ON "role_grants" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR member_id IN (SELECT id FROM members WHERE actor_id = (SELECT app_actor_id())));--> statement-breakpoint
CREATE POLICY "role_grants_insert" ON "role_grants" FOR INSERT WITH CHECK (((SELECT holds_organization_permission('org.members.manage')) OR (project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[]) AND role_id = ANY(ARRAY(SELECT r.id FROM roles r WHERE array_to_string(r.permissions, ' ') !~ '(^| )org[.]')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "role_grants_update" ON "role_grants" FOR UPDATE USING (((SELECT holds_organization_permission('org.members.manage')) OR (project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[]) AND role_id = ANY(ARRAY(SELECT r.id FROM roles r WHERE array_to_string(r.permissions, ' ') !~ '(^| )org[.]')))) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (((SELECT holds_organization_permission('org.members.manage')) OR (project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[]) AND role_id = ANY(ARRAY(SELECT r.id FROM roles r WHERE array_to_string(r.permissions, ' ') !~ '(^| )org[.]')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "role_grants" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "role_grants" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (revoked_at) ON "role_grants" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "role_grants" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER role_grants_frozen_columns BEFORE UPDATE ON "role_grants" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('revoked_at');--> statement-breakpoint
CREATE TRIGGER role_grants_set_once BEFORE UPDATE ON "role_grants" FOR EACH ROW EXECUTE FUNCTION guard_set_once('revoked_at');--> statement-breakpoint
CREATE TRIGGER role_grants_set_updated_at BEFORE UPDATE ON "role_grants" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "actor_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "actor_grants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "actor_grants_select" ON "actor_grants" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "actor_grants_insert" ON "actor_grants" FOR INSERT WITH CHECK (((actor_id IN (SELECT id FROM actors WHERE kind = 'check') AND permission = 'project.assignments.complete' AND project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])) OR (actor_id IN (SELECT id FROM actors WHERE kind = 'app') AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "actor_grants_update" ON "actor_grants" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (((SELECT holds_organization_permission('org.manage')) OR actor_id = (SELECT app_actor_id())) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "actor_grants" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "actor_grants" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (revoked_at) ON "actor_grants" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "actor_grants" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER actor_grants_frozen_columns BEFORE UPDATE ON "actor_grants" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('revoked_at');--> statement-breakpoint
CREATE TRIGGER actor_grants_set_once BEFORE UPDATE ON "actor_grants" FOR EACH ROW EXECUTE FUNCTION guard_set_once('revoked_at');--> statement-breakpoint
ALTER TABLE "object_namings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "object_namings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "object_namings_select" ON "object_namings" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "object_namings_insert" ON "object_namings" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "object_namings_update" ON "object_namings" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "object_namings" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "object_namings" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (active_until) ON "object_namings" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER object_namings_owner_scope BEFORE INSERT OR UPDATE ON "object_namings" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('object_id', 'objects', 'object', 'same');--> statement-breakpoint
CREATE TRIGGER object_namings_set_once BEFORE UPDATE ON "object_namings" FOR EACH ROW EXECUTE FUNCTION guard_set_once('active_until');--> statement-breakpoint
ALTER TABLE "attribute_archive_periods" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attribute_archive_periods" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "attribute_archive_periods_select" ON "attribute_archive_periods" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "attribute_archive_periods_insert" ON "attribute_archive_periods" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "attribute_archive_periods_update" ON "attribute_archive_periods" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "attribute_archive_periods" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "attribute_archive_periods" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (archived_until) ON "attribute_archive_periods" TO ofrecord_app;--> statement-breakpoint
ALTER TABLE "objects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "objects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "objects_select" ON "objects" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "objects_insert" ON "objects" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "objects_update" ON "objects" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "objects" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "objects" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (name, plural_name) ON "objects" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER objects_set_updated_at BEFORE UPDATE ON "objects" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "attributes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attributes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "attributes_select" ON "attributes" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "attributes_insert" ON "attributes" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "attributes_update" ON "attributes" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "attributes" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "attributes" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (name, is_required, is_unique, default_value, config, archived_at) ON "attributes" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER attributes_owner_scope BEFORE INSERT OR UPDATE ON "attributes" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('object_id', 'objects', 'object', 'same', 'process_id', 'processes', 'process', 'same');--> statement-breakpoint
CREATE TRIGGER attributes_set_updated_at BEFORE UPDATE ON "attributes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "records" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "records_select" ON "records" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT record_id FROM cases)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "records_insert" ON "records" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "records_update" ON "records" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "records" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "records" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (updated_at, archived_at) ON "records" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "records" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER records_owner_scope BEFORE INSERT OR UPDATE OF object_id, organization_id, project_id ON "records" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('object_id', 'objects', 'object', 'same');--> statement-breakpoint
CREATE TRIGGER records_set_updated_at BEFORE UPDATE ON "records" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "attribute_values" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attribute_values" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "attribute_values_select" ON "attribute_values" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[]) OR record_id IN (SELECT id FROM records)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "attribute_values_insert" ON "attribute_values" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "attribute_values_update" ON "attribute_values" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "attribute_values" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "attribute_values" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (active_until) ON "attribute_values" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER attribute_values_frozen_columns BEFORE UPDATE ON "attribute_values" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('active_until', 'enforced_unique');--> statement-breakpoint
ALTER TABLE "import_jobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "import_jobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "import_jobs_select" ON "import_jobs" FOR SELECT USING ((((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (created_by_actor_id = (SELECT app_actor_id()) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) OR (project_id IS NULL AND (SELECT member_holds_organization_permission('project.write')) AND (SELECT member_holds_organization_permission('project.cases.read_all'))) OR ((project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[])) AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])))) OR (SELECT app_is_worker()));--> statement-breakpoint
CREATE POLICY "import_jobs_insert" ON "import_jobs" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "import_jobs_update" ON "import_jobs" FOR UPDATE USING ((((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (created_by_actor_id = (SELECT app_actor_id()) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) OR (project_id IS NULL AND (SELECT member_holds_organization_permission('project.write')) AND (SELECT member_holds_organization_permission('project.cases.read_all'))) OR ((project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[])) AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])))) OR (SELECT app_is_worker())) WITH CHECK (((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) OR (SELECT app_is_worker()));--> statement-breakpoint
CREATE POLICY "import_jobs_delete" ON "import_jobs" FOR DELETE USING (((SELECT app_is_worker()) AND updated_at < now() - interval '30 days' AND status = 'draft') OR ((SELECT app_is_worker()) AND status = 'draft' AND discarded_at < now() - interval '1 day'));--> statement-breakpoint
REVOKE UPDATE ON "import_jobs" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "import_jobs" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (rows, mapping, overrides, on_match, plan_version, discarded_at, discarded_by_actor_id, applying_at, apply_error, undoing_at, undo_error, outcome, status, applied_by_actor_id, applied_at, undo_until, undone_by_actor_id, undone_at, updated_at) ON "import_jobs" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER import_jobs_set_updated_at BEFORE UPDATE ON "import_jobs" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "processes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "processes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "processes_select" ON "processes" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "processes_insert" ON "processes" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "processes_update" ON "processes" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "processes" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "processes" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (current_version_id, name, archived_at, archived_by_actor_id) ON "processes" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER processes_set_updated_at BEFORE UPDATE ON "processes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "process_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "process_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "process_versions_select" ON "process_versions" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "process_versions_insert" ON "process_versions" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "process_versions" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "process_versions" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER process_versions_owner_scope BEFORE INSERT OR UPDATE ON "process_versions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('process_id', 'processes', 'process', 'same');--> statement-breakpoint
CREATE TRIGGER process_versions_append_only BEFORE UPDATE OR DELETE ON "process_versions" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER process_versions_no_truncate BEFORE TRUNCATE ON "process_versions" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "cases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "cases_select" ON "cases" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((created_by_actor_id = (SELECT app_actor_id()) OR id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "cases_insert" ON "cases" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "cases_update" ON "cases" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "cases" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "cases" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (process_version_id, final_state, ended_at, title, calendar, stage_ids) ON "cases" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "cases" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER cases_owner_scope BEFORE INSERT OR UPDATE ON "cases" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('process_id', 'processes', 'process', 'same');--> statement-breakpoint
CREATE TRIGGER cases_set_updated_at BEFORE UPDATE ON "cases" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "case_participants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_participants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "case_participants_select" ON "case_participants" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
CREATE POLICY "case_participants_insert" ON "case_participants" FOR INSERT WITH CHECK (pg_trigger_depth() > 0 AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
GRANT SELECT, INSERT ON "case_participants" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "case_participants" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "case_participants" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER case_participants_owner_scope BEFORE INSERT OR UPDATE ON "case_participants" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER case_participants_append_only BEFORE UPDATE OR DELETE ON "case_participants" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER case_participants_no_truncate BEFORE TRUNCATE ON "case_participants" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "case_requirements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_requirements" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "case_requirements_select" ON "case_requirements" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "case_requirements_insert" ON "case_requirements" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "case_requirements_update" ON "case_requirements" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "case_requirements" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "case_requirements" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (kind, enforcement, status, awaiting_reconfirmation, origin, spec, opened_at, due_at, paused_at, closed_by_history_id, name, no_one_able_since, no_one_able_cause) ON "case_requirements" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER case_requirements_owner_scope BEFORE INSERT OR UPDATE ON "case_requirements" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER case_requirements_set_updated_at BEFORE UPDATE ON "case_requirements" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "assignments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assignments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "assignments_select" ON "assignments" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "assignments_insert" ON "assignments" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "assignments_update" ON "assignments" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "assignments" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "assignments" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (assignee_role, barred_actor_ids, status, completed_by_history_id, closed_at, due_at, reminders_sent, reminders_max, reminded_at) ON "assignments" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER assignments_owner_scope BEFORE INSERT OR UPDATE ON "assignments" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER assignments_set_updated_at BEFORE UPDATE ON "assignments" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "document_types" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_types" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "document_types_select" ON "document_types" FOR SELECT USING (organization_id = ANY((SELECT visible_organization_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "document_types_insert" ON "document_types" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "document_types_update" ON "document_types" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "document_types" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "document_types" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (outside) ON "document_types" TO ofrecord_app;--> statement-breakpoint
ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "documents_select" ON "documents" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT document_id FROM evidence WHERE document_id IS NOT NULL) OR id IN (SELECT document_id FROM pages WHERE document_id IS NOT NULL)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "documents_insert" ON "documents" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "documents_update" ON "documents" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "documents" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "documents" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (name, current_version_id, archived_at) ON "documents" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER documents_set_updated_at BEFORE UPDATE ON "documents" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "document_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "document_versions_select" ON "document_versions" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((document_id IN (SELECT id FROM documents)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "document_versions_insert" ON "document_versions" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "document_versions_update" ON "document_versions" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "document_versions" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "document_versions" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (status, failure_reason, source_changed_at, ready_at) ON "document_versions" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER document_versions_owner_scope BEFORE INSERT OR UPDATE ON "document_versions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('document_id', 'documents', 'document', 'same');--> statement-breakpoint
CREATE TRIGGER document_versions_frozen_columns BEFORE UPDATE ON "document_versions" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('status', 'failure_reason', 'source_changed_at', 'ready_at');--> statement-breakpoint
ALTER TABLE "renditions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "renditions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "renditions_select" ON "renditions" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((document_version_id IN (SELECT id FROM document_versions)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "renditions_insert" ON "renditions" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "renditions" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "renditions" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER renditions_owner_scope BEFORE INSERT OR UPDATE ON "renditions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('document_version_id', 'document_versions', 'version', 'same');--> statement-breakpoint
CREATE TRIGGER renditions_append_only BEFORE UPDATE OR DELETE ON "renditions" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER renditions_no_truncate BEFORE TRUNCATE ON "renditions" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "files" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "files_select" ON "files" FOR SELECT USING (organization_id = (SELECT session_organization_id()) AND (created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT file_id FROM document_versions) OR id IN (SELECT file_id FROM renditions WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM audit_packages WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM audit_package_renewals WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM hold_exports WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM exports WHERE file_id IS NOT NULL AND created_by_actor_id = (SELECT app_actor_id()))));--> statement-breakpoint
CREATE POLICY "files_insert" ON "files" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
GRANT SELECT, INSERT ON "files" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "files" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER files_append_only BEFORE UPDATE OR DELETE ON "files" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER files_no_truncate BEFORE TRUNCATE ON "files" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "pending_uploads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "pending_uploads" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "pending_uploads_select" ON "pending_uploads" FOR SELECT USING ((organization_id = (SELECT session_organization_id()) AND created_by_actor_id = (SELECT app_actor_id())) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_is_worker()) AND expires_at < now()));--> statement-breakpoint
CREATE POLICY "pending_uploads_insert" ON "pending_uploads" FOR INSERT WITH CHECK (((organization_id = (SELECT session_organization_id()) AND created_by_actor_id = (SELECT app_actor_id())) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())))) AND (project_id IS NULL OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "pending_uploads_update" ON "pending_uploads" FOR UPDATE USING ((organization_id = (SELECT session_organization_id()) AND created_by_actor_id = (SELECT app_actor_id())) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())))) WITH CHECK ((organization_id = (SELECT session_organization_id()) AND created_by_actor_id = (SELECT app_actor_id())) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
CREATE POLICY "pending_uploads_delete" ON "pending_uploads" FOR DELETE USING ((SELECT app_is_worker()) AND expires_at < now());--> statement-breakpoint
REVOKE UPDATE ON "pending_uploads" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "pending_uploads" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (confirmed_at, expires_at, sha256, read_size, read_text, read_at) ON "pending_uploads" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER pending_uploads_owner_scope BEFORE INSERT OR UPDATE ON "pending_uploads" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('document_id', 'documents', 'document', 'same');--> statement-breakpoint
CREATE TRIGGER pending_uploads_frozen_columns BEFORE UPDATE ON "pending_uploads" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('confirmed_at', 'expires_at', 'sha256', 'read_size', 'read_text', 'read_at');--> statement-breakpoint
CREATE TRIGGER pending_uploads_set_updated_at BEFORE UPDATE ON "pending_uploads" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "forms" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "forms" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "forms_select" ON "forms" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "forms_insert" ON "forms" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "forms_update" ON "forms" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "forms" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "forms" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (current_version_id, name, archived_at, archived_by_actor_id) ON "forms" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER forms_set_updated_at BEFORE UPDATE ON "forms" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "form_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "form_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "form_versions_select" ON "form_versions" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "form_versions_insert" ON "form_versions" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "form_versions" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "form_versions" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER form_versions_owner_scope BEFORE INSERT OR UPDATE ON "form_versions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('form_id', 'forms', 'form', 'same');--> statement-breakpoint
CREATE TRIGGER form_versions_append_only BEFORE UPDATE OR DELETE ON "form_versions" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER form_versions_no_truncate BEFORE TRUNCATE ON "form_versions" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "form_responses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "form_responses" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "form_responses_select" ON "form_responses" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT form_response_id FROM evidence WHERE form_response_id IS NOT NULL) OR id IN (SELECT intake_form_response_id FROM cases WHERE intake_form_response_id IS NOT NULL)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "form_responses_insert" ON "form_responses" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "form_responses" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "form_responses" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER form_responses_append_only BEFORE UPDATE OR DELETE ON "form_responses" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER form_responses_no_truncate BEFORE TRUNCATE ON "form_responses" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "evidence" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "evidence" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "evidence_select" ON "evidence" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "evidence_insert" ON "evidence" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "evidence" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "evidence" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER evidence_owner_scope BEFORE INSERT OR UPDATE ON "evidence" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER evidence_append_only BEFORE UPDATE OR DELETE ON "evidence" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER evidence_no_truncate BEFORE TRUNCATE ON "evidence" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "policies" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "policies" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "policies_select" ON "policies" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "policies_insert" ON "policies" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "policies_update" ON "policies" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "policies" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "policies" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (current_version_id, name, archived_at, archived_by_actor_id) ON "policies" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER policies_set_updated_at BEFORE UPDATE ON "policies" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "policy_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "policy_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "policy_versions_select" ON "policy_versions" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "policy_versions_insert" ON "policy_versions" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "policy_versions" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "policy_versions" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER policy_versions_owner_scope BEFORE INSERT OR UPDATE ON "policy_versions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('policy_id', 'policies', 'policy', 'same');--> statement-breakpoint
CREATE TRIGGER policy_versions_append_only BEFORE UPDATE OR DELETE ON "policy_versions" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER policy_versions_no_truncate BEFORE TRUNCATE ON "policy_versions" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "case_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_history" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "case_history_select" ON "case_history" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "case_history_insert" ON "case_history" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "case_history" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "case_history" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER case_history_owner_scope BEFORE INSERT OR UPDATE ON "case_history" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER case_history_append_only BEFORE UPDATE OR DELETE ON "case_history" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER case_history_no_truncate BEFORE TRUNCATE ON "case_history" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "unsent_texts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "unsent_texts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "unsent_texts_select" ON "unsent_texts" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_is_worker()) AND updated_at < now() - interval '30 days' AND place <> 'version'));--> statement-breakpoint
CREATE POLICY "unsent_texts_insert" ON "unsent_texts" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (case_id IS NULL OR case_id IN (SELECT id FROM cases)) AND (record_id IS NULL OR record_id IN (SELECT id FROM records)) AND (process_id IS NULL OR process_id IN (SELECT id FROM processes)) AND (form_id IS NULL OR form_id IN (SELECT id FROM forms)) AND (policy_id IS NULL OR policy_id IN (SELECT id FROM policies)) AND (object_id IS NULL OR object_id IN (SELECT id FROM objects)) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "unsent_texts_update" ON "unsent_texts" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (case_id IS NULL OR case_id IN (SELECT id FROM cases)) AND (record_id IS NULL OR record_id IN (SELECT id FROM records)) AND (process_id IS NULL OR process_id IN (SELECT id FROM processes)) AND (form_id IS NULL OR form_id IN (SELECT id FROM forms)) AND (policy_id IS NULL OR policy_id IN (SELECT id FROM policies)) AND (object_id IS NULL OR object_id IN (SELECT id FROM objects)) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "unsent_texts_delete" ON "unsent_texts" FOR DELETE USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_is_worker()) AND updated_at < now() - interval '30 days' AND place <> 'version' AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
CREATE POLICY "unsent_texts_records_select" ON "unsent_texts" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "unsent_texts" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "unsent_texts" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (body, client_at) ON "unsent_texts" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "unsent_texts" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER unsent_texts_owner_scope BEFORE INSERT OR UPDATE ON "unsent_texts" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same', 'record_id', 'records', 'record', 'same', 'process_id', 'processes', 'process', 'same', 'form_id', 'forms', 'form', 'same', 'policy_id', 'policies', 'policy', 'same', 'object_id', 'objects', 'object', 'same');--> statement-breakpoint
CREATE TRIGGER unsent_texts_set_updated_at BEFORE UPDATE ON "unsent_texts" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "delivery_failures" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "delivery_failures" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "delivery_failures_select" ON "delivery_failures" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "delivery_failures_insert" ON "delivery_failures" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "delivery_failures" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "delivery_failures" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER delivery_failures_owner_scope BEFORE INSERT OR UPDATE ON "delivery_failures" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same', 'assignment_id', 'assignments', 'assignment', 'same');--> statement-breakpoint
CREATE TRIGGER delivery_failures_append_only BEFORE UPDATE OR DELETE ON "delivery_failures" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER delivery_failures_no_truncate BEFORE TRUNCATE ON "delivery_failures" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "access_codes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "access_codes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "access_codes_select" ON "access_codes" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "access_codes_insert" ON "access_codes" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "access_codes_update" ON "access_codes" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "access_codes" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "access_codes" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (failed_attempts, locked_at, replaced_at) ON "access_codes" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER access_codes_owner_scope BEFORE INSERT OR UPDATE ON "access_codes" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER access_codes_frozen_columns BEFORE UPDATE ON "access_codes" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('failed_attempts', 'locked_at', 'replaced_at');--> statement-breakpoint
ALTER TABLE "decisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "decisions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "decisions_select" ON "decisions" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "decisions_insert" ON "decisions" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "decisions_update" ON "decisions" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "decisions" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "decisions" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (superseded_by_history_id) ON "decisions" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER decisions_owner_scope BEFORE INSERT OR UPDATE ON "decisions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER decisions_frozen_columns BEFORE UPDATE ON "decisions" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('superseded_by_history_id');--> statement-breakpoint
ALTER TABLE "check_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "check_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "check_runs_select" ON "check_runs" FOR SELECT USING ((case_id IS NOT NULL AND (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (case_id IS NULL AND created_by_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "check_runs_insert" ON "check_runs" FOR INSERT WITH CHECK ((created_by_actor_id = (SELECT app_actor_id()) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "check_runs_update" ON "check_runs" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "check_runs" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "check_runs" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (case_id) ON "check_runs" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER check_runs_owner_scope BEFORE INSERT OR UPDATE ON "check_runs" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same', 'process_id', 'processes', 'process', 'same');--> statement-breakpoint
CREATE TRIGGER check_runs_frozen_columns BEFORE UPDATE ON "check_runs" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('case_id');--> statement-breakpoint
ALTER TABLE "check_run_allowances" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "check_run_allowances" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "check_run_allowances_select" ON "check_run_allowances" FOR SELECT USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "check_run_allowances_insert" ON "check_run_allowances" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "check_run_allowances_update" ON "check_run_allowances" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "check_run_allowances" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "check_run_allowances" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (tokens, refilled_at) ON "check_run_allowances" TO ofrecord_app;--> statement-breakpoint
ALTER TABLE "audit_packages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_packages" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "audit_packages_select" ON "audit_packages" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (created_by_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (((SELECT app_actor_id()) IS NULL AND package_hash = NULLIF(current_setting('app.audit_package_hash', true), '')) AND status = 'ready'));--> statement-breakpoint
CREATE POLICY "audit_packages_insert" ON "audit_packages" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "audit_packages_update" ON "audit_packages" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "audit_packages" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "audit_packages" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (status, failure_reason, file_id, package_hash, manifest_hash, generator_version, generated_at, case_numbers, signing_key_id, timestamped_at, timestamp_authority) ON "audit_packages" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER audit_packages_owner_scope BEFORE INSERT OR UPDATE ON "audit_packages" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER audit_packages_frozen_columns BEFORE UPDATE ON "audit_packages" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('status', 'failure_reason', 'file_id', 'package_hash', 'manifest_hash', 'generator_version', 'generated_at', 'case_numbers', 'signing_key_id', 'timestamped_at', 'timestamp_authority');--> statement-breakpoint
CREATE TRIGGER audit_packages_set_updated_at BEFORE UPDATE ON "audit_packages" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "audit_package_cases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_package_cases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "audit_package_cases_select" ON "audit_package_cases" FOR SELECT USING (audit_package_id IN (SELECT id FROM audit_packages) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "audit_package_cases_insert" ON "audit_package_cases" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "audit_package_cases" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "audit_package_cases" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER audit_package_cases_owner_scope BEFORE INSERT OR UPDATE ON "audit_package_cases" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER audit_package_cases_append_only BEFORE UPDATE OR DELETE ON "audit_package_cases" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER audit_package_cases_no_truncate BEFORE TRUNCATE ON "audit_package_cases" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "audit_package_renewals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_package_renewals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "audit_package_renewals_select" ON "audit_package_renewals" FOR SELECT USING ((audit_package_id IN (SELECT id FROM audit_packages) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (SELECT app_is_worker()));--> statement-breakpoint
CREATE POLICY "audit_package_renewals_insert" ON "audit_package_renewals" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "audit_package_renewals" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "audit_package_renewals" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER audit_package_renewals_append_only BEFORE UPDATE OR DELETE ON "audit_package_renewals" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER audit_package_renewals_no_truncate BEFORE TRUNCATE ON "audit_package_renewals" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "delegations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "delegations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "delegations_select" ON "delegations" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "delegations_insert" ON "delegations" FOR INSERT WITH CHECK ((from_actor_id = (SELECT app_actor_id()) OR (project_id = ANY((SELECT permitted_project_ids('project.assignments.manage'))::uuid[]) AND to_actor_id <> (SELECT app_actor_id()))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "delegations_update" ON "delegations" FOR UPDATE USING ((from_actor_id = (SELECT app_actor_id()) OR project_id = ANY((SELECT permitted_project_ids('project.assignments.manage'))::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK ((from_actor_id = (SELECT app_actor_id()) OR project_id = ANY((SELECT permitted_project_ids('project.assignments.manage'))::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
REVOKE UPDATE ON "delegations" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "delegations" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (revoked_at) ON "delegations" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER delegations_frozen_columns BEFORE UPDATE ON "delegations" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('revoked_at');--> statement-breakpoint
CREATE TRIGGER delegations_set_once BEFORE UPDATE ON "delegations" FOR EACH ROW EXECUTE FUNCTION guard_set_once('revoked_at');--> statement-breakpoint
ALTER TABLE "project_audit_watches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "project_audit_watches" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "project_audit_watches_select" ON "project_audit_watches" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "project_audit_watches_insert" ON "project_audit_watches" FOR INSERT WITH CHECK (project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[]) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "project_audit_watches_update" ON "project_audit_watches" FOR UPDATE USING (project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[]) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[]) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "project_audit_watches_delete" ON "project_audit_watches" FOR DELETE USING (project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[]) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
REVOKE UPDATE ON "project_audit_watches" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "project_audit_watches" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (process_id, starts_cases) ON "project_audit_watches" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER project_audit_watches_owner_scope BEFORE INSERT OR UPDATE ON "project_audit_watches" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('process_id', 'processes', 'process', 'same');--> statement-breakpoint
CREATE TRIGGER project_audit_watches_set_updated_at BEFORE UPDATE ON "project_audit_watches" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "comments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "comments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "comments_select" ON "comments" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[]) OR record_id IN (SELECT id FROM records)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "comments_insert" ON "comments" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "comments_update" ON "comments" FOR UPDATE USING ((author_actor_id = (SELECT app_actor_id()) OR project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) AND ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK ((author_actor_id = (SELECT app_actor_id()) OR project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) AND deleted_by_actor_id = (SELECT app_actor_id()) AND ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
REVOKE UPDATE ON "comments" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "comments" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (deleted_at, deleted_by_actor_id) ON "comments" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER comments_owner_scope BEFORE INSERT OR UPDATE ON "comments" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same', 'record_id', 'records', 'record', 'same');--> statement-breakpoint
CREATE TRIGGER comments_frozen_columns BEFORE UPDATE ON "comments" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('deleted_at', 'deleted_by_actor_id');--> statement-breakpoint
ALTER TABLE "comment_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "comment_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "comment_versions_select" ON "comment_versions" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[]) OR record_id IN (SELECT id FROM records)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "comment_versions_insert" ON "comment_versions" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND (comment_id, COALESCE(case_id, record_id)) IN (SELECT c.id, COALESCE(c.case_id, c.record_id) FROM comments c WHERE c.author_actor_id = (SELECT app_actor_id()) AND c.deleted_at IS NULL) AND ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "comment_versions" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "comment_versions" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER comment_versions_owner_scope BEFORE INSERT OR UPDATE ON "comment_versions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('comment_id', 'comments', 'comment', 'same');--> statement-breakpoint
CREATE TRIGGER comment_versions_append_only BEFORE UPDATE OR DELETE ON "comment_versions" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER comment_versions_no_truncate BEFORE TRUNCATE ON "comment_versions" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "comment_resolutions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "comment_resolutions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "comment_resolutions_select" ON "comment_resolutions" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[]) OR record_id IN (SELECT id FROM records)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "comment_resolutions_insert" ON "comment_resolutions" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND (comment_id, COALESCE(case_id, record_id)) IN (SELECT c.id, COALESCE(c.case_id, c.record_id) FROM comments c WHERE c.parent_comment_id IS NULL) AND ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "comment_resolutions" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "comment_resolutions" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER comment_resolutions_owner_scope BEFORE INSERT OR UPDATE ON "comment_resolutions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('comment_id', 'comments', 'comment', 'same');--> statement-breakpoint
CREATE TRIGGER comment_resolutions_append_only BEFORE UPDATE OR DELETE ON "comment_resolutions" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER comment_resolutions_no_truncate BEFORE TRUNCATE ON "comment_resolutions" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "case_reads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_reads" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "case_reads_select" ON "case_reads" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
CREATE POLICY "case_reads_insert" ON "case_reads" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "case_reads_update" ON "case_reads" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "case_reads" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "case_reads" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (read_through) ON "case_reads" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER case_reads_owner_scope BEFORE INSERT OR UPDATE ON "case_reads" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER case_reads_set_updated_at BEFORE UPDATE ON "case_reads" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "inbox_states" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "inbox_states" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "inbox_states_select" ON "inbox_states" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
CREATE POLICY "inbox_states_insert" ON "inbox_states" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id IS NULL OR project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "inbox_states_update" ON "inbox_states" FOR UPDATE USING ((actor_id = (SELECT app_actor_id()) AND (project_id IS NULL OR project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())))) WITH CHECK ((actor_id = (SELECT app_actor_id()) AND (project_id IS NULL OR project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
REVOKE UPDATE ON "inbox_states" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "inbox_states" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (read_through, done_through, snoozed_until, snoozed_at, unsnoozed_at, marked_unread_at) ON "inbox_states" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER inbox_states_owner_scope BEFORE INSERT OR UPDATE ON "inbox_states" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER inbox_states_set_updated_at BEFORE UPDATE ON "inbox_states" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "case_follows" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_follows" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "case_follows_select" ON "case_follows" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
CREATE POLICY "case_follows_insert" ON "case_follows" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "case_follows_update" ON "case_follows" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "case_follows" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "case_follows" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (following) ON "case_follows" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER case_follows_owner_scope BEFORE INSERT OR UPDATE ON "case_follows" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER case_follows_set_updated_at BEFORE UPDATE ON "case_follows" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "case_reminders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_reminders" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "case_reminders_select" ON "case_reminders" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
CREATE POLICY "case_reminders_insert" ON "case_reminders" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "case_reminders_update" ON "case_reminders" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "case_reminders_delete" ON "case_reminders" FOR DELETE USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
REVOKE UPDATE ON "case_reminders" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "case_reminders" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (remind_at) ON "case_reminders" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER case_reminders_owner_scope BEFORE INSERT OR UPDATE ON "case_reminders" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER case_reminders_set_updated_at BEFORE UPDATE ON "case_reminders" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "notification_preferences" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "notification_preferences" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "notification_preferences_select" ON "notification_preferences" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
CREATE POLICY "notification_preferences_insert" ON "notification_preferences" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "notification_preferences_update" ON "notification_preferences" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "notification_preferences" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "notification_preferences" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (mode) ON "notification_preferences" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER notification_preferences_set_updated_at BEFORE UPDATE ON "notification_preferences" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "view_preferences" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "view_preferences" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "view_preferences_select" ON "view_preferences" FOR SELECT USING (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "view_preferences_insert" ON "view_preferences" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "view_preferences_update" ON "view_preferences" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "view_preferences_delete" ON "view_preferences" FOR DELETE USING (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "view_preferences" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "view_preferences" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (display, filter, insight) ON "view_preferences" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER view_preferences_set_updated_at BEFORE UPDATE ON "view_preferences" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "view_tabs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "view_tabs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "view_tabs_select" ON "view_tabs" FOR SELECT USING (view_id IN (SELECT id FROM views) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "view_tabs_insert" ON "view_tabs" FOR INSERT WITH CHECK ((project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[]) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])) AND view_id IN (SELECT id FROM views WHERE is_shared) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "view_tabs_update" ON "view_tabs" FOR UPDATE USING ((project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[]) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])) AND view_id IN (SELECT id FROM views WHERE is_shared) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK ((project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[]) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])) AND view_id IN (SELECT id FROM views WHERE is_shared) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "view_tabs_delete" ON "view_tabs" FOR DELETE USING ((project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[]) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])) AND view_id IN (SELECT id FROM views WHERE is_shared) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
REVOKE UPDATE ON "view_tabs" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "view_tabs" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (position) ON "view_tabs" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER view_tabs_owner_scope BEFORE INSERT OR UPDATE ON "view_tabs" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('view_id', 'views', 'view', 'same');--> statement-breakpoint
CREATE TRIGGER view_tabs_set_updated_at BEFORE UPDATE ON "view_tabs" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "view_favorites" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "view_favorites" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "view_favorites_select" ON "view_favorites" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
CREATE POLICY "view_favorites_insert" ON "view_favorites" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "view_favorites_update" ON "view_favorites" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "view_favorites_delete" ON "view_favorites" FOR DELETE USING ((actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
REVOKE UPDATE ON "view_favorites" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "view_favorites" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (position, folder) ON "view_favorites" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER view_favorites_owner_scope BEFORE INSERT OR UPDATE ON "view_favorites" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('view_id', 'views', 'view', 'same');--> statement-breakpoint
CREATE TRIGGER view_favorites_set_updated_at BEFORE UPDATE ON "view_favorites" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "view_subscriptions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "view_subscriptions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "view_subscriptions_select" ON "view_subscriptions" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
CREATE POLICY "view_subscriptions_insert" ON "view_subscriptions" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "view_subscriptions_update" ON "view_subscriptions" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "view_subscriptions_delete" ON "view_subscriptions" FOR DELETE USING ((actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
REVOKE UPDATE ON "view_subscriptions" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "view_subscriptions" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (status_changes) ON "view_subscriptions" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER view_subscriptions_owner_scope BEFORE INSERT OR UPDATE ON "view_subscriptions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('view_id', 'views', 'view', 'same');--> statement-breakpoint
CREATE TRIGGER view_subscriptions_set_updated_at BEFORE UPDATE ON "view_subscriptions" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "views" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "views" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "views_select" ON "views" FOR SELECT USING ((project_id = ANY((SELECT visible_project_ids())::uuid[]) AND (is_shared OR owner_actor_id = (SELECT app_actor_id()))) OR ((project_id IS NULL AND target = 'audit_events' AND (organization_id = (SELECT session_organization_id())) AND (SELECT holds_organization_permission('org.audit.read'))) AND (is_shared OR owner_actor_id = (SELECT app_actor_id()))));--> statement-breakpoint
CREATE POLICY "views_insert" ON "views" FOR INSERT WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND ((NOT is_shared AND owner_actor_id = (SELECT app_actor_id())) OR (is_shared AND ((owner_actor_id = (SELECT app_actor_id()) AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])))) OR (project_id IS NULL AND target = 'audit_events' AND (organization_id = (SELECT session_organization_id())) AND (SELECT holds_organization_permission('org.audit.read')))));--> statement-breakpoint
CREATE POLICY "views_update" ON "views" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND ((NOT is_shared AND owner_actor_id = (SELECT app_actor_id())) OR (is_shared AND ((owner_actor_id = (SELECT app_actor_id()) AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])))) OR ((project_id IS NULL AND target = 'audit_events' AND (organization_id = (SELECT session_organization_id())) AND (SELECT holds_organization_permission('org.audit.read'))) AND (owner_actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage'))))) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND ((NOT is_shared AND owner_actor_id = (SELECT app_actor_id())) OR (is_shared AND ((owner_actor_id = (SELECT app_actor_id()) AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])))) OR ((project_id IS NULL AND target = 'audit_events' AND (organization_id = (SELECT session_organization_id())) AND (SELECT holds_organization_permission('org.audit.read'))) AND (owner_actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage')))));--> statement-breakpoint
CREATE POLICY "views_delete" ON "views" FOR DELETE USING (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND ((NOT is_shared AND owner_actor_id = (SELECT app_actor_id())) OR (is_shared AND ((owner_actor_id = (SELECT app_actor_id()) AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])))) OR ((project_id IS NULL AND target = 'audit_events' AND (organization_id = (SELECT session_organization_id())) AND (SELECT holds_organization_permission('org.audit.read'))) AND (owner_actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage')))));--> statement-breakpoint
REVOKE UPDATE ON "views" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "views" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (name, process_id, definition, definition_schema_version, is_shared) ON "views" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER views_owner_scope BEFORE INSERT OR UPDATE ON "views" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('process_id', 'processes', 'process', 'same', 'object_id', 'objects', 'object', 'or_organization');--> statement-breakpoint
CREATE TRIGGER views_set_updated_at BEFORE UPDATE ON "views" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "magic_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "magic_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "magic_links_select" ON "magic_links" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((assignment_id IN (SELECT id FROM assignments)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR ((SELECT app_actor_id()) IS NULL AND token_hash = NULLIF(current_setting('app.magic_link_hash', true), '')) OR ((SELECT app_is_worker()) AND expires_at < now()));--> statement-breakpoint
CREATE POLICY "magic_links_insert" ON "magic_links" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "magic_links_update" ON "magic_links" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "magic_links_delete" ON "magic_links" FOR DELETE USING ((SELECT app_is_worker()) AND expires_at < now());--> statement-breakpoint
REVOKE UPDATE ON "magic_links" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "magic_links" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (used_at, revoked_at, opened_at) ON "magic_links" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER magic_links_owner_scope BEFORE INSERT OR UPDATE ON "magic_links" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('assignment_id', 'assignments', 'assignment', 'same');--> statement-breakpoint
CREATE TRIGGER magic_links_frozen_columns BEFORE UPDATE ON "magic_links" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('used_at', 'revoked_at', 'opened_at');--> statement-breakpoint
CREATE TRIGGER magic_links_set_once BEFORE UPDATE ON "magic_links" FOR EACH ROW EXECUTE FUNCTION guard_set_once('used_at', 'revoked_at', 'opened_at');--> statement-breakpoint
CREATE TRIGGER magic_links_set_updated_at BEFORE UPDATE ON "magic_links" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "notifications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "notifications" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "notifications_select" ON "notifications" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id()))) AND ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id IS NULL OR case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])))));--> statement-breakpoint
CREATE POLICY "notifications_insert" ON "notifications" FOR INSERT WITH CHECK (((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) AND ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "notifications_update" ON "notifications" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "notifications" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "notifications" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (sent_at, dropped_at, drop_reason, provider_message_id, sealed_message, subject) ON "notifications" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER notifications_owner_scope BEFORE INSERT OR UPDATE ON "notifications" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('assignment_id', 'assignments', 'assignment', 'same', 'case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER notifications_frozen_columns BEFORE UPDATE ON "notifications" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('sent_at', 'dropped_at', 'drop_reason', 'provider_message_id', 'sealed_message', 'subject');--> statement-breakpoint
CREATE TRIGGER notifications_set_updated_at BEFORE UPDATE ON "notifications" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "sessions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "sessions_select" ON "sessions" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND token_hash = NULLIF(current_setting('app.session_token_hash', true), '')) OR ((SELECT app_is_worker()) AND expires_at < now()));--> statement-breakpoint
CREATE POLICY "sessions_insert" ON "sessions" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "sessions_update" ON "sessions" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "sessions_delete" ON "sessions" FOR DELETE USING ((SELECT app_is_worker()) AND expires_at < now());--> statement-breakpoint
REVOKE UPDATE ON "sessions" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "sessions" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (last_seen_at, revoked_at) ON "sessions" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER sessions_frozen_columns BEFORE UPDATE ON "sessions" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('last_seen_at', 'revoked_at');--> statement-breakpoint
CREATE TRIGGER sessions_set_once BEFORE UPDATE ON "sessions" FOR EACH ROW EXECUTE FUNCTION guard_set_once('revoked_at');--> statement-breakpoint
CREATE TRIGGER sessions_set_updated_at BEFORE UPDATE ON "sessions" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "audit_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "audit_events_select" ON "audit_events" FOR SELECT USING (organization_id = ANY((SELECT visible_organization_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "audit_events_insert" ON "audit_events" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND organization_id = (SELECT app_organization_id()) AND created_by_actor_id = (SELECT system_actor_id FROM organizations WHERE id = (SELECT app_organization_id()))));--> statement-breakpoint
GRANT SELECT, INSERT ON "audit_events" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "audit_events" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON "audit_events" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON "audit_events" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "events_select" ON "events" FOR SELECT USING (((created_by_actor_id = (SELECT app_actor_id()) AND type NOT IN ('notification.created', 'inbox_state.changed')) OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) OR type LIKE ANY (ARRAY['case.%', 'assignment.%', 'notice.%', 'evidence.%', 'definition.%', 'audit\_package.%', 'check\_run.%', 'member.%', 'role\_grant.%', 'delegation.%', 'project.%', 'organization.%', 'installation.%', 'webhook.%', 'page.%', 'context.%']) OR (type LIKE 'document.%' AND (subject_id IN (SELECT id FROM documents))) OR (type LIKE 'document\_version.%' AND (subject_id IN (SELECT id FROM document_versions))) OR (type LIKE 'record.%' AND (subject_id IN (SELECT id FROM records))) OR (type LIKE 'comment.%' AND (subject_id IN (SELECT id FROM comments))) OR (type LIKE 'draft.%' AND (subject_id IN (SELECT id FROM drafts))) OR (type LIKE 'meeting.%' AND (subject_id IN (SELECT id FROM meetings))) OR (type LIKE 'transcript.%' AND (subject_id IN (SELECT meeting_id FROM meeting_attendees WHERE actor_id = (SELECT app_actor_id()) AND kind = 'member') AND subject_id IN (SELECT id FROM meetings))) OR (type LIKE 'view.%' AND ((payload->>'shared')::boolean OR (payload->>'owner_actor_id')::uuid = (SELECT app_actor_id()))) OR (type LIKE 'notification.%' AND ((payload->>'actor_id')::uuid = (SELECT app_actor_id()))) OR (type LIKE 'inbox\_state.%' AND ((payload->>'actor_id')::uuid = (SELECT app_actor_id())))) AND ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR (((case_id IS NULL AND (type NOT LIKE 'audit\_package.%' OR subject_id IN (SELECT id FROM audit_packages))) OR case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])))) OR (SELECT app_is_worker()));--> statement-breakpoint
CREATE POLICY "events_insert" ON "events" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "events" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "events" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER events_owner_scope BEFORE INSERT OR UPDATE ON "events" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER events_append_only BEFORE UPDATE OR DELETE ON "events" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER events_no_truncate BEFORE TRUNCATE ON "events" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "jobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "jobs_select" ON "jobs" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR (SELECT app_is_worker()));--> statement-breakpoint
CREATE POLICY "jobs_insert" ON "jobs" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "jobs_update" ON "jobs" FOR UPDATE USING (organization_id = (SELECT session_organization_id()) OR (SELECT app_is_worker())) WITH CHECK (organization_id = (SELECT session_organization_id()) OR (SELECT app_is_worker()));--> statement-breakpoint
CREATE POLICY "jobs_delete" ON "jobs" FOR DELETE USING (completed_at IS NOT NULL AND (organization_id = (SELECT session_organization_id()) OR (SELECT app_is_worker())));--> statement-breakpoint
REVOKE UPDATE ON "jobs" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "jobs" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (run_at, locked_at, locked_by, attempts, last_error, completed_at, key) ON "jobs" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER jobs_frozen_columns BEFORE UPDATE ON "jobs" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('run_at', 'locked_at', 'locked_by', 'attempts', 'last_error', 'completed_at', 'key');--> statement-breakpoint
CREATE TRIGGER jobs_set_updated_at BEFORE UPDATE ON "jobs" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "chat_identities" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chat_identities" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "chat_identities_select" ON "chat_identities" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage')) OR (SELECT app_is_worker())) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "chat_identities_insert" ON "chat_identities" FOR INSERT WITH CHECK ((actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "chat_identities_update" ON "chat_identities" FOR UPDATE USING ((actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage')) OR (SELECT app_is_worker())) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage')) OR (SELECT app_is_worker())) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "chat_identities_records_select" ON "chat_identities" FOR SELECT TO ofrecord_records USING (revoked_at IS NULL AND platform = NULLIF(current_setting('app.records_chat_platform', true), '') AND tenant_id = NULLIF(current_setting('app.records_chat_tenant', true), '') AND user_id = NULLIF(current_setting('app.records_chat_user', true), ''));--> statement-breakpoint
REVOKE UPDATE ON "chat_identities" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "chat_identities" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (app_user_id, display_name, basis, service_url, conversation_id, revoked_at) ON "chat_identities" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "chat_identities" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER chat_identities_set_once BEFORE UPDATE ON "chat_identities" FOR EACH ROW EXECUTE FUNCTION guard_set_once('revoked_at');--> statement-breakpoint
CREATE TRIGGER chat_identities_set_updated_at BEFORE UPDATE ON "chat_identities" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "chat_workspaces" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chat_workspaces" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "chat_workspaces_select" ON "chat_workspaces" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "chat_workspaces_insert" ON "chat_workspaces" FOR INSERT WITH CHECK ((SELECT holds_organization_permission('org.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "chat_workspaces_update" ON "chat_workspaces" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK ((SELECT holds_organization_permission('org.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "chat_workspaces_records_select" ON "chat_workspaces" FOR SELECT TO ofrecord_records USING (revoked_at IS NULL AND platform = NULLIF(current_setting('app.records_chat_platform', true), '') AND tenant_id = NULLIF(current_setting('app.records_chat_tenant', true), ''));--> statement-breakpoint
REVOKE UPDATE ON "chat_workspaces" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "chat_workspaces" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (name, scopes, token_sealed, state_nonce, revoked_at, revoked_by_actor_id) ON "chat_workspaces" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT (organization_id, platform, tenant_id, revoked_at) ON "chat_workspaces" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER chat_workspaces_set_once BEFORE UPDATE ON "chat_workspaces" FOR EACH ROW EXECUTE FUNCTION guard_set_once('revoked_at', 'revoked_by_actor_id');--> statement-breakpoint
CREATE TRIGGER chat_workspaces_set_updated_at BEFORE UPDATE ON "chat_workspaces" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "chat_cards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chat_cards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "chat_cards_select" ON "chat_cards" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "chat_cards_insert" ON "chat_cards" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "chat_cards_update" ON "chat_cards" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "chat_cards" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "chat_cards" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (state, line, shown_version, evidence_ids, service_url, conversation_id, message_id, revision, rendered_revision) ON "chat_cards" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER chat_cards_owner_scope BEFORE INSERT OR UPDATE ON "chat_cards" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same', 'assignment_id', 'assignments', 'assignment', 'same');--> statement-breakpoint
CREATE TRIGGER chat_cards_set_updated_at BEFORE UPDATE ON "chat_cards" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "chat_interactions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chat_interactions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "chat_interactions_select" ON "chat_interactions" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "chat_interactions_insert" ON "chat_interactions" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "chat_interactions" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "chat_interactions" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER chat_interactions_owner_scope BEFORE INSERT OR UPDATE ON "chat_interactions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same', 'chat_card_id', 'chat_cards', 'card', 'same');--> statement-breakpoint
CREATE TRIGGER chat_interactions_append_only BEFORE UPDATE OR DELETE ON "chat_interactions" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER chat_interactions_no_truncate BEFORE TRUNCATE ON "chat_interactions" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "oauth_clients" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "oauth_clients" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "oauth_clients_select" ON "oauth_clients" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "oauth_clients_insert" ON "oauth_clients" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "oauth_clients_update" ON "oauth_clients" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "oauth_clients" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "oauth_clients" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (revoked_at, revoked_by_actor_id) ON "oauth_clients" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER oauth_clients_set_once BEFORE UPDATE ON "oauth_clients" FOR EACH ROW EXECUTE FUNCTION guard_set_once('revoked_at', 'revoked_by_actor_id');--> statement-breakpoint
CREATE TRIGGER oauth_clients_set_updated_at BEFORE UPDATE ON "oauth_clients" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "oauth_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "oauth_grants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "oauth_grants_select" ON "oauth_grants" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND code_hash = NULLIF(current_setting('app.oauth_secret_hash', true), '')) OR ((SELECT app_actor_id()) IS NULL AND access_hash = NULLIF(current_setting('app.oauth_secret_hash', true), '')) OR ((SELECT app_actor_id()) IS NULL AND refresh_hash = NULLIF(current_setting('app.oauth_secret_hash', true), '')));--> statement-breakpoint
CREATE POLICY "oauth_grants_insert" ON "oauth_grants" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "oauth_grants_update" ON "oauth_grants" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "oauth_grants_records_select" ON "oauth_grants" FOR SELECT TO ofrecord_records USING (grace_until < now());--> statement-breakpoint
REVOKE UPDATE ON "oauth_grants" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "oauth_grants" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (code_used_at, access_hash, access_expires_at, refresh_hash, refresh_expires_at, grace_hash, grace_answer, grace_until, revoked_at) ON "oauth_grants" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT (organization_id, grace_until) ON "oauth_grants" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER oauth_grants_set_once BEFORE UPDATE ON "oauth_grants" FOR EACH ROW EXECUTE FUNCTION guard_set_once('code_used_at', 'revoked_at');--> statement-breakpoint
CREATE TRIGGER oauth_grants_set_updated_at BEFORE UPDATE ON "oauth_grants" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "oauth_retired_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "oauth_retired_tokens" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "oauth_retired_tokens_select" ON "oauth_retired_tokens" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND token_hash = NULLIF(current_setting('app.oauth_secret_hash', true), '')));--> statement-breakpoint
CREATE POLICY "oauth_retired_tokens_insert" ON "oauth_retired_tokens" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
GRANT SELECT, INSERT ON "oauth_retired_tokens" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "oauth_retired_tokens" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER oauth_retired_tokens_append_only BEFORE UPDATE OR DELETE ON "oauth_retired_tokens" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER oauth_retired_tokens_no_truncate BEFORE TRUNCATE ON "oauth_retired_tokens" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "installations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "installations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "installations_select" ON "installations" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND client_id = NULLIF(current_setting('app.installation_client_id', true), '')));--> statement-breakpoint
CREATE POLICY "installations_insert" ON "installations" FOR INSERT WITH CHECK (((SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "installations_update" ON "installations" FOR UPDATE USING (((SELECT holds_organization_permission('org.manage')) OR actor_id = (SELECT app_actor_id())) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (((SELECT holds_organization_permission('org.manage')) OR actor_id = (SELECT app_actor_id())) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "installations" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "installations" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (name, public_key, api_version, version, manifest, sensitive, project_ids, pending_manifest, pending_at, approved_by_actor_id, approved_at, uninstalled_at, uninstalled_by_actor_id, secret_hash) ON "installations" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER installations_set_once BEFORE UPDATE ON "installations" FOR EACH ROW EXECUTE FUNCTION guard_set_once('uninstalled_at', 'uninstalled_by_actor_id');--> statement-breakpoint
CREATE TRIGGER installations_set_updated_at BEFORE UPDATE ON "installations" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "installation_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "installation_tokens" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "installation_tokens_select" ON "installation_tokens" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND token_hash = NULLIF(current_setting('app.installation_token_hash', true), '')) OR ((SELECT app_is_worker()) AND expires_at < now()));--> statement-breakpoint
CREATE POLICY "installation_tokens_insert" ON "installation_tokens" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "installation_tokens_update" ON "installation_tokens" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "installation_tokens_delete" ON "installation_tokens" FOR DELETE USING ((SELECT app_is_worker()) AND expires_at < now());--> statement-breakpoint
REVOKE UPDATE ON "installation_tokens" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "installation_tokens" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (revoked_at, last_used_at) ON "installation_tokens" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER installation_tokens_set_once BEFORE UPDATE ON "installation_tokens" FOR EACH ROW EXECUTE FUNCTION guard_set_once('revoked_at');--> statement-breakpoint
ALTER TABLE "signing_secrets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "signing_secrets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "signing_secrets_select" ON "signing_secrets" FOR SELECT USING ((webhook_id IN (SELECT id FROM webhooks) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "signing_secrets_insert" ON "signing_secrets" FOR INSERT WITH CHECK ((webhook_id IN (SELECT id FROM webhooks) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "signing_secrets_update" ON "signing_secrets" FOR UPDATE USING ((webhook_id IN (SELECT id FROM webhooks) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((webhook_id IN (SELECT id FROM webhooks) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "signing_secrets" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "signing_secrets" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (expires_at) ON "signing_secrets" TO ofrecord_app;--> statement-breakpoint
ALTER TABLE "webhooks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "webhooks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "webhooks_select" ON "webhooks" FOR SELECT USING ((owner_actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "webhooks_insert" ON "webhooks" FOR INSERT WITH CHECK ((owner_actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "webhooks_update" ON "webhooks" FOR UPDATE USING ((owner_actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((owner_actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "webhooks" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "webhooks" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (url, description, events, status, disabled_reason, disabled_at, cursor, deleted_at, deleted_by_actor_id) ON "webhooks" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER webhooks_set_once BEFORE UPDATE ON "webhooks" FOR EACH ROW EXECUTE FUNCTION guard_set_once('deleted_at', 'deleted_by_actor_id');--> statement-breakpoint
CREATE TRIGGER webhooks_set_updated_at BEFORE UPDATE ON "webhooks" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "case_callbacks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_callbacks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "case_callbacks_select" ON "case_callbacks" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR ((SELECT app_is_worker()) AND ended_at IS NULL AND expires_at < now()));--> statement-breakpoint
CREATE POLICY "case_callbacks_insert" ON "case_callbacks" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "case_callbacks_update" ON "case_callbacks" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "case_callbacks" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "case_callbacks" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (cursor, ended_at, end_reason, url_sealed) ON "case_callbacks" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER case_callbacks_owner_scope BEFORE INSERT OR UPDATE ON "case_callbacks" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER case_callbacks_set_updated_at BEFORE UPDATE ON "case_callbacks" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "webhook_deliveries_select" ON "webhook_deliveries" FOR SELECT USING ((webhook_id IN (SELECT id FROM webhooks) OR case_callback_id IN (SELECT id FROM case_callbacks) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())) OR ((SELECT app_is_worker()) AND updated_at < now() - interval '30 days' AND status <> 'pending'));--> statement-breakpoint
CREATE POLICY "webhook_deliveries_insert" ON "webhook_deliveries" FOR INSERT WITH CHECK ((webhook_id IN (SELECT id FROM webhooks) OR case_callback_id IN (SELECT id FROM case_callbacks) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "webhook_deliveries_update" ON "webhook_deliveries" FOR UPDATE USING ((webhook_id IN (SELECT id FROM webhooks) OR case_callback_id IN (SELECT id FROM case_callbacks) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((webhook_id IN (SELECT id FROM webhooks) OR case_callback_id IN (SELECT id FROM case_callbacks) OR (SELECT holds_organization_permission('org.manage'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "webhook_deliveries_delete" ON "webhook_deliveries" FOR DELETE USING ((SELECT app_is_worker()) AND updated_at < now() - interval '30 days' AND status <> 'pending');--> statement-breakpoint
REVOKE UPDATE ON "webhook_deliveries" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "webhook_deliveries" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (status, attempts, next_attempt_at, delivered_at) ON "webhook_deliveries" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER webhook_deliveries_set_updated_at BEFORE UPDATE ON "webhook_deliveries" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "webhook_delivery_attempts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "webhook_delivery_attempts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "webhook_delivery_attempts_select" ON "webhook_delivery_attempts" FOR SELECT USING ((delivery_id IN (SELECT id FROM webhook_deliveries)) AND (organization_id = (SELECT session_organization_id())) OR ((SELECT app_is_worker()) AND created_at < now() - interval '30 days'));--> statement-breakpoint
CREATE POLICY "webhook_delivery_attempts_insert" ON "webhook_delivery_attempts" FOR INSERT WITH CHECK ((delivery_id IN (SELECT id FROM webhook_deliveries)) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "webhook_delivery_attempts_delete" ON "webhook_delivery_attempts" FOR DELETE USING ((SELECT app_is_worker()) AND created_at < now() - interval '30 days');--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "webhook_delivery_attempts" TO ofrecord_app;--> statement-breakpoint
ALTER TABLE "email_addresses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "email_addresses" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "email_addresses_select" ON "email_addresses" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "email_addresses_insert" ON "email_addresses" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "email_addresses_update" ON "email_addresses" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "email_addresses" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "email_addresses" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (state, failed_at, notification_id, permanent, transient_failures, cleared_at, cleared_by_actor_id) ON "email_addresses" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER email_addresses_set_updated_at BEFORE UPDATE ON "email_addresses" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "drafts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "drafts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "drafts_select" ON "drafts" FOR SELECT USING ((owner_actor_id = (SELECT app_actor_id()) OR (id::text = NULLIF(current_setting('app.draft_audit_id', true), '') AND (SELECT member_holds_organization_permission('org.audit.read')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "drafts_insert" ON "drafts" FOR INSERT WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "drafts_update" ON "drafts" FOR UPDATE USING (owner_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "drafts" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "drafts" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (amended_input, provenance, base_version, status, discard_reason, resolved_at, resolved_by_actor_id, sent_channel, result) ON "drafts" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER drafts_owner_scope BEFORE INSERT OR UPDATE ON "drafts" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER drafts_frozen_columns BEFORE UPDATE ON "drafts" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('amended_input', 'provenance', 'base_version', 'status', 'discard_reason', 'resolved_at', 'resolved_by_actor_id', 'sent_channel', 'result');--> statement-breakpoint
CREATE TRIGGER drafts_set_updated_at BEFORE UPDATE ON "drafts" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "draft_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "draft_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "draft_events_select" ON "draft_events" FOR SELECT USING (draft_id IN (SELECT id FROM drafts) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "draft_events_insert" ON "draft_events" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND draft_id IN (SELECT id FROM drafts) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
GRANT SELECT, INSERT ON "draft_events" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "draft_events" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER draft_events_append_only BEFORE UPDATE OR DELETE ON "draft_events" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER draft_events_no_truncate BEFORE TRUNCATE ON "draft_events" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "draft_outcomes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "draft_outcomes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "draft_outcomes_select" ON "draft_outcomes" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "draft_outcomes_insert" ON "draft_outcomes" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND draft_id IN (SELECT id FROM drafts WHERE owner_actor_id = (SELECT app_actor_id()) AND status IN ('sent', 'discarded')) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "draft_outcomes" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "draft_outcomes" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER draft_outcomes_owner_scope BEFORE INSERT OR UPDATE ON "draft_outcomes" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER draft_outcomes_append_only BEFORE UPDATE OR DELETE ON "draft_outcomes" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER draft_outcomes_no_truncate BEFORE TRUNCATE ON "draft_outcomes" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "query_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "query_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "query_runs_select" ON "query_runs" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "query_runs_insert" ON "query_runs" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "query_runs" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "query_runs" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER query_runs_append_only BEFORE UPDATE OR DELETE ON "query_runs" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER query_runs_no_truncate BEFORE TRUNCATE ON "query_runs" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "conversations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "conversations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "conversations_select" ON "conversations" FOR SELECT USING (owner_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "conversations_insert" ON "conversations" FOR INSERT WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "conversations_update" ON "conversations" FOR UPDATE USING (owner_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "conversations" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "conversations" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (title, updated_at) ON "conversations" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER conversations_set_updated_at BEFORE UPDATE ON "conversations" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "case_briefs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_briefs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "case_briefs_select" ON "case_briefs" FOR SELECT USING (owner_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "case_briefs_insert" ON "case_briefs" FOR INSERT WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND created_by_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
GRANT SELECT, INSERT ON "case_briefs" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "case_briefs" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER case_briefs_owner_scope BEFORE INSERT OR UPDATE ON "case_briefs" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER case_briefs_append_only BEFORE UPDATE OR DELETE ON "case_briefs" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER case_briefs_no_truncate BEFORE TRUNCATE ON "case_briefs" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "conversation_turns" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "conversation_turns" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "conversation_turns_select" ON "conversation_turns" FOR SELECT USING (conversation_id IN (SELECT id FROM conversations) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "conversation_turns_insert" ON "conversation_turns" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND conversation_id IN (SELECT id FROM conversations) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
GRANT SELECT, INSERT ON "conversation_turns" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "conversation_turns" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER conversation_turns_append_only BEFORE UPDATE OR DELETE ON "conversation_turns" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER conversation_turns_no_truncate BEFORE TRUNCATE ON "conversation_turns" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "permission_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "permission_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "permission_rules_select" ON "permission_rules" FOR SELECT USING ((layer <> 'person' OR owner_actor_id = (SELECT app_actor_id())) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "permission_rules_insert" ON "permission_rules" FOR INSERT WITH CHECK (((layer = 'person' AND owner_actor_id = (SELECT app_actor_id())) OR (layer = 'project' AND project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) OR (layer = 'organization' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
GRANT SELECT, INSERT ON "permission_rules" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "permission_rules" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER permission_rules_append_only BEFORE UPDATE OR DELETE ON "permission_rules" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER permission_rules_no_truncate BEFORE TRUNCATE ON "permission_rules" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "permission_modes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "permission_modes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "permission_modes_select" ON "permission_modes" FOR SELECT USING ((layer <> 'person' OR owner_actor_id = (SELECT app_actor_id())) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "permission_modes_insert" ON "permission_modes" FOR INSERT WITH CHECK (((layer = 'person' AND owner_actor_id = (SELECT app_actor_id())) OR (layer = 'project' AND project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) OR (layer = 'organization' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "permission_modes_update" ON "permission_modes" FOR UPDATE USING (((layer = 'person' AND owner_actor_id = (SELECT app_actor_id())) OR (layer = 'project' AND project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) OR (layer = 'organization' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (((layer = 'person' AND owner_actor_id = (SELECT app_actor_id())) OR (layer = 'project' AND project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) OR (layer = 'organization' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "permission_modes_delete" ON "permission_modes" FOR DELETE USING (((layer = 'person' AND owner_actor_id = (SELECT app_actor_id())) OR (layer = 'project' AND project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[])) OR (layer = 'organization' AND (SELECT holds_organization_permission('org.manage')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "permission_modes" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "permission_modes" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (modes) ON "permission_modes" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER permission_modes_set_updated_at BEFORE UPDATE ON "permission_modes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "case_opens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_opens" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "case_opens_select" ON "case_opens" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "case_opens_insert" ON "case_opens" FOR INSERT WITH CHECK ((actor_id = (SELECT app_actor_id()) OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id()))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "case_opens" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "case_opens" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER case_opens_owner_scope BEFORE INSERT OR UPDATE ON "case_opens" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER case_opens_append_only BEFORE UPDATE OR DELETE ON "case_opens" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER case_opens_no_truncate BEFORE TRUNCATE ON "case_opens" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "assignment_notices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assignment_notices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "assignment_notices_select" ON "assignment_notices" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "assignment_notices_insert" ON "assignment_notices" FOR INSERT WITH CHECK (((id, assignment_id, channel, sent_at) IN (SELECT n.id, n.assignment_id, 'email', n.sent_at FROM notifications n WHERE n.sent_at IS NOT NULL) OR (id, assignment_id, channel, sent_at) IN (SELECT k.id, k.assignment_id, k.platform, k.updated_at FROM chat_cards k WHERE k.message_id IS NOT NULL)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "assignment_notices" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "assignment_notices" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER assignment_notices_owner_scope BEFORE INSERT OR UPDATE ON "assignment_notices" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same', 'assignment_id', 'assignments', 'assignment', 'same');--> statement-breakpoint
CREATE TRIGGER assignment_notices_append_only BEFORE UPDATE OR DELETE ON "assignment_notices" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER assignment_notices_no_truncate BEFORE TRUNCATE ON "assignment_notices" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "pages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "pages" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "pages_select" ON "pages" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "pages_insert" ON "pages" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "pages_update" ON "pages" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "pages_records_select" ON "pages" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "pages" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "pages" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (title, head_revision_id, writer_actor_id, writer_until, ready_to_freeze_at, document_id, archived_at) ON "pages" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "pages" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER pages_owner_scope BEFORE INSERT OR UPDATE ON "pages" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER pages_frozen_columns BEFORE UPDATE ON "pages" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('title', 'head_revision_id', 'writer_actor_id', 'writer_until', 'ready_to_freeze_at', 'document_id', 'archived_at');--> statement-breakpoint
CREATE TRIGGER pages_set_once BEFORE UPDATE ON "pages" FOR EACH ROW EXECUTE FUNCTION guard_set_once('document_id');--> statement-breakpoint
CREATE TRIGGER pages_set_updated_at BEFORE UPDATE ON "pages" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "meetings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "meetings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "meetings_select" ON "meetings" FOR SELECT USING (id NOT IN (SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id NOT IN (SELECT id FROM cases)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "meetings_insert" ON "meetings" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "meetings_update" ON "meetings" FOR UPDATE USING (id NOT IN (SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id NOT IN (SELECT id FROM cases)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "meetings_records_select" ON "meetings" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "meetings" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "meetings" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (title, source, starts_at, ends_at, platform_meeting, platform_state, capture_state, capture_settings, capture_actor_id, capture_degraded_at, minutes_sent_at, archived_at) ON "meetings" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "meetings" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER meetings_frozen_columns BEFORE UPDATE ON "meetings" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('title', 'source', 'starts_at', 'ends_at', 'platform_meeting', 'platform_state', 'capture_state', 'capture_settings', 'capture_actor_id', 'capture_degraded_at', 'minutes_sent_at', 'archived_at');--> statement-breakpoint
CREATE TRIGGER meetings_set_updated_at BEFORE UPDATE ON "meetings" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "page_revisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "page_revisions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "page_revisions_select" ON "page_revisions" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "page_revisions_insert" ON "page_revisions" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND page_id IN (SELECT id FROM pages) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "page_revisions_records_select" ON "page_revisions" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
GRANT SELECT, INSERT ON "page_revisions" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "page_revisions" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "page_revisions" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER page_revisions_owner_scope BEFORE INSERT OR UPDATE ON "page_revisions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('page_id', 'pages', 'page', 'same');--> statement-breakpoint
CREATE TRIGGER page_revisions_append_only BEFORE UPDATE OR DELETE ON "page_revisions" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER page_revisions_no_truncate BEFORE TRUNCATE ON "page_revisions" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "text_references" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "text_references" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "text_references_select" ON "text_references" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[]) OR record_id IN (SELECT id FROM records)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "text_references_insert" ON "text_references" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "text_references_records_select" ON "text_references" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
GRANT SELECT, INSERT ON "text_references" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "text_references" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "text_references" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER text_references_owner_scope BEFORE INSERT OR UPDATE ON "text_references" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same', 'record_id', 'records', 'record', 'same');--> statement-breakpoint
CREATE TRIGGER text_references_append_only BEFORE UPDATE OR DELETE ON "text_references" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER text_references_no_truncate BEFORE TRUNCATE ON "text_references" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "context_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "context_items" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "context_items_select" ON "context_items" FOR SELECT USING ((created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT cl.context_item_id FROM context_links cl WHERE cl.unlinked_at IS NULL AND cl.case_id IN (SELECT id FROM cases))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "context_items_insert" ON "context_items" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "context_items_update" ON "context_items" FOR UPDATE USING ((created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT cl.context_item_id FROM context_links cl WHERE cl.unlinked_at IS NULL AND cl.case_id IN (SELECT id FROM cases))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "context_items_records_select" ON "context_items" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "context_items" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "context_items" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (outside, url, title, excerpt, body, content_hash, occurred_at, visibility, source_account, fetched_at, gone_at) ON "context_items" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "context_items" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER context_items_frozen_columns BEFORE UPDATE ON "context_items" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('outside', 'url', 'title', 'excerpt', 'body', 'content_hash', 'occurred_at', 'visibility', 'source_account', 'fetched_at', 'gone_at');--> statement-breakpoint
CREATE TRIGGER context_items_set_updated_at BEFORE UPDATE ON "context_items" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "context_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "context_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "context_links_select" ON "context_links" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "context_links_insert" ON "context_links" FOR INSERT WITH CHECK (case_id IN (SELECT id FROM cases) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "context_links_update" ON "context_links" FOR UPDATE USING (case_id IN (SELECT id FROM cases) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "context_links_records_select" ON "context_links" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "context_links" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "context_links" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (linked_by, rule, linked_by_actor_id, linked_at, confirmed_at, unlinked_at, unlinked_by_actor_id) ON "context_links" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "context_links" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER context_links_owner_scope BEFORE INSERT OR UPDATE ON "context_links" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER context_links_frozen_columns BEFORE UPDATE ON "context_links" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('linked_by', 'rule', 'linked_by_actor_id', 'linked_at', 'confirmed_at', 'unlinked_at', 'unlinked_by_actor_id');--> statement-breakpoint
CREATE TRIGGER context_links_set_updated_at BEFORE UPDATE ON "context_links" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "meeting_cases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "meeting_cases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "meeting_cases_select" ON "meeting_cases" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "meeting_cases_insert" ON "meeting_cases" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "meeting_cases_records_select" ON "meeting_cases" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
GRANT SELECT, INSERT ON "meeting_cases" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "meeting_cases" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "meeting_cases" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER meeting_cases_owner_scope BEFORE INSERT OR UPDATE ON "meeting_cases" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('meeting_id', 'meetings', 'meeting', 'same', 'case_id', 'cases', 'case', 'same');--> statement-breakpoint
CREATE TRIGGER meeting_cases_append_only BEFORE UPDATE OR DELETE ON "meeting_cases" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER meeting_cases_no_truncate BEFORE TRUNCATE ON "meeting_cases" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "meeting_attendees" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "meeting_attendees" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "meeting_attendees_select" ON "meeting_attendees" FOR SELECT USING (meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "meeting_attendees_insert" ON "meeting_attendees" FOR INSERT WITH CHECK (meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "meeting_attendees_update" ON "meeting_attendees" FOR UPDATE USING (meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "meeting_attendees_records_select" ON "meeting_attendees" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "meeting_attendees" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "meeting_attendees" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (attended, joined_at, left_at) ON "meeting_attendees" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "meeting_attendees" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER meeting_attendees_owner_scope BEFORE INSERT OR UPDATE ON "meeting_attendees" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('meeting_id', 'meetings', 'meeting', 'same');--> statement-breakpoint
CREATE TRIGGER meeting_attendees_frozen_columns BEFORE UPDATE ON "meeting_attendees" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('attended', 'joined_at', 'left_at');--> statement-breakpoint
CREATE TRIGGER meeting_attendees_set_updated_at BEFORE UPDATE ON "meeting_attendees" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "meeting_consent_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "meeting_consent_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "meeting_consent_events_select" ON "meeting_consent_events" FOR SELECT USING (meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "meeting_consent_events_insert" ON "meeting_consent_events" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "meeting_consent_events" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "meeting_consent_events" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER meeting_consent_events_owner_scope BEFORE INSERT OR UPDATE ON "meeting_consent_events" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('meeting_id', 'meetings', 'meeting', 'same');--> statement-breakpoint
CREATE TRIGGER meeting_consent_events_append_only BEFORE UPDATE OR DELETE ON "meeting_consent_events" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER meeting_consent_events_no_truncate BEFORE TRUNCATE ON "meeting_consent_events" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "transcript_segments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "transcript_segments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "transcript_segments_select" ON "transcript_segments" FOR SELECT USING ((meeting_id IN (SELECT meeting_id FROM meeting_attendees WHERE actor_id = (SELECT app_actor_id()) AND kind = 'member') OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())) AND meeting_id IN (SELECT id FROM meetings WHERE source = 'teams'))) AND meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "transcript_segments_insert" ON "transcript_segments" FOR INSERT WITH CHECK ((meeting_id IN (SELECT id FROM meetings WHERE capture_actor_id = (SELECT app_actor_id())) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())) AND meeting_id IN (SELECT id FROM meetings WHERE source = 'teams'))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "transcript_segments_records_select" ON "transcript_segments" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "transcript_segments_records_update" ON "transcript_segments" FOR UPDATE TO ofrecord_records USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "transcript_segments_records_delete" ON "transcript_segments" FOR DELETE TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
GRANT SELECT, INSERT ON "transcript_segments" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "transcript_segments" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, DELETE ON "transcript_segments" TO ofrecord_records;--> statement-breakpoint
GRANT UPDATE (text, redacted_at) ON "transcript_segments" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER transcript_segments_owner_scope BEFORE INSERT OR UPDATE ON "transcript_segments" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('meeting_id', 'meetings', 'meeting', 'same');--> statement-breakpoint
CREATE TRIGGER transcript_segments_append_only BEFORE UPDATE OR DELETE ON "transcript_segments" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER transcript_segments_no_truncate BEFORE TRUNCATE ON "transcript_segments" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER transcript_segments_frozen_columns BEFORE UPDATE ON "transcript_segments" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('text', 'redacted_at');--> statement-breakpoint
ALTER TABLE "personal_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "personal_notes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "personal_notes_select" ON "personal_notes" FOR SELECT USING (owner_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "personal_notes_insert" ON "personal_notes" FOR INSERT WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "personal_notes_update" ON "personal_notes" FOR UPDATE USING (owner_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "personal_notes_records_select" ON "personal_notes" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "personal_notes_records_delete" ON "personal_notes" FOR DELETE TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "personal_notes" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "personal_notes" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (content, client_at, added_document_version_id, deleted_at) ON "personal_notes" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, DELETE ON "personal_notes" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER personal_notes_owner_scope BEFORE INSERT OR UPDATE ON "personal_notes" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('meeting_id', 'meetings', 'meeting', 'same');--> statement-breakpoint
CREATE TRIGGER personal_notes_frozen_columns BEFORE UPDATE ON "personal_notes" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('content', 'client_at', 'added_document_version_id', 'deleted_at');--> statement-breakpoint
CREATE TRIGGER personal_notes_set_updated_at BEFORE UPDATE ON "personal_notes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "platform_summaries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "platform_summaries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "platform_summaries_select" ON "platform_summaries" FOR SELECT USING ((meeting_id IN (SELECT meeting_id FROM meeting_attendees WHERE actor_id = (SELECT app_actor_id()) AND kind = 'member') OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())) AND meeting_id IN (SELECT id FROM meetings WHERE source = 'teams'))) AND meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "platform_summaries_insert" ON "platform_summaries" FOR INSERT WITH CHECK ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())) AND meeting_id IN (SELECT id FROM meetings WHERE source = 'teams') AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "platform_summaries" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "platform_summaries" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER platform_summaries_owner_scope BEFORE INSERT OR UPDATE ON "platform_summaries" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('meeting_id', 'meetings', 'meeting', 'same');--> statement-breakpoint
CREATE TRIGGER platform_summaries_append_only BEFORE UPDATE OR DELETE ON "platform_summaries" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER platform_summaries_no_truncate BEFORE TRUNCATE ON "platform_summaries" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "account_connections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_connections" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "account_connections_select" ON "account_connections" FOR SELECT USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "account_connections_insert" ON "account_connections" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "account_connections_update" ON "account_connections" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "account_connections" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "account_connections" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (account, token_sealed, scopes, revoked_at) ON "account_connections" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER account_connections_set_once BEFORE UPDATE ON "account_connections" FOR EACH ROW EXECUTE FUNCTION guard_set_once('revoked_at');--> statement-breakpoint
CREATE TRIGGER account_connections_set_updated_at BEFORE UPDATE ON "account_connections" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "platform_subscriptions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "platform_subscriptions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "platform_subscriptions_select" ON "platform_subscriptions" FOR SELECT USING ((((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT holds_organization_permission('org.manage')) AND organization_id = (SELECT session_organization_id()))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "platform_subscriptions_insert" ON "platform_subscriptions" FOR INSERT WITH CHECK (((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) AND meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "platform_subscriptions_update" ON "platform_subscriptions" FOR UPDATE USING ((((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT holds_organization_permission('org.manage')) AND organization_id = (SELECT session_organization_id()))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK ((((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT holds_organization_permission('org.manage')) AND organization_id = (SELECT session_organization_id()))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
REVOKE UPDATE ON "platform_subscriptions" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "platform_subscriptions" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (expires_at, renewed_at, ended_at) ON "platform_subscriptions" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER platform_subscriptions_owner_scope BEFORE INSERT OR UPDATE ON "platform_subscriptions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('meeting_id', 'meetings', 'meeting', 'same');--> statement-breakpoint
CREATE TRIGGER platform_subscriptions_frozen_columns BEFORE UPDATE ON "platform_subscriptions" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('expires_at', 'renewed_at', 'ended_at');--> statement-breakpoint
CREATE TRIGGER platform_subscriptions_set_updated_at BEFORE UPDATE ON "platform_subscriptions" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "legal_holds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "legal_holds" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "legal_holds_select" ON "legal_holds" FOR SELECT USING ((SELECT holds_organization_permission('org.records.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "legal_holds_insert" ON "legal_holds" FOR INSERT WITH CHECK ((SELECT holds_organization_permission('org.records.manage')) AND created_by_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "legal_holds_update" ON "legal_holds" FOR UPDATE USING ((SELECT holds_organization_permission('org.records.manage')) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((SELECT holds_organization_permission('org.records.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "legal_holds_records_select" ON "legal_holds" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "legal_holds" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "legal_holds" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (released_at, released_by_actor_id, protection_ended_at, protection_ended_by_actor_id) ON "legal_holds" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "legal_holds" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER legal_holds_frozen_columns BEFORE UPDATE ON "legal_holds" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('released_at', 'released_by_actor_id', 'protection_ended_at', 'protection_ended_by_actor_id');--> statement-breakpoint
CREATE TRIGGER legal_holds_set_updated_at BEFORE UPDATE ON "legal_holds" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "exports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "exports" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "exports_select" ON "exports" FOR SELECT USING ((created_by_actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.audit.read'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "exports_insert" ON "exports" FOR INSERT WITH CHECK (((SELECT holds_organization_permission('org.audit.read')) OR kind IN ('case_list', 'record_list')) AND created_by_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "exports_update" ON "exports" FOR UPDATE USING ((((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) AND ((SELECT holds_organization_permission('org.audit.read')) OR kind IN ('case_list', 'record_list')) OR created_by_actor_id = (SELECT app_actor_id()) AND NOT (kind IN ('case_list', 'record_list')) AND (SELECT holds_organization_permission('org.audit.read'))) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) AND ((SELECT holds_organization_permission('org.audit.read')) OR kind IN ('case_list', 'record_list')) OR created_by_actor_id = (SELECT app_actor_id()) AND NOT (kind IN ('case_list', 'record_list')) AND (SELECT holds_organization_permission('org.audit.read'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "exports" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "exports" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (status, failure_reason, counts, left_out, file_id, sha256, size_bytes, ready_at, expires_at, filename, read_scope) ON "exports" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER exports_frozen_columns BEFORE UPDATE ON "exports" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('status', 'failure_reason', 'counts', 'left_out', 'file_id', 'sha256', 'size_bytes', 'ready_at', 'expires_at', 'filename', 'read_scope');--> statement-breakpoint
CREATE TRIGGER exports_set_updated_at BEFORE UPDATE ON "exports" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "hold_exports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "hold_exports" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "hold_exports_select" ON "hold_exports" FOR SELECT USING (((SELECT holds_organization_permission('org.records.manage')) OR (SELECT holds_organization_permission('org.audit.read'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "hold_exports_insert" ON "hold_exports" FOR INSERT WITH CHECK (false);--> statement-breakpoint
CREATE POLICY "hold_exports_update" ON "hold_exports" FOR UPDATE USING (file_id IS NULL AND (SELECT holds_organization_permission('org.records.manage')) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((SELECT holds_organization_permission('org.records.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "hold_exports_records_insert" ON "hold_exports" FOR INSERT TO ofrecord_records WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "hold_exports" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "hold_exports" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (file_id) ON "hold_exports" TO ofrecord_app;--> statement-breakpoint
GRANT INSERT ON "hold_exports" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER hold_exports_frozen_columns BEFORE UPDATE ON "hold_exports" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('file_id');--> statement-breakpoint
ALTER TABLE "disposals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "disposals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "disposals_select" ON "disposals" FOR SELECT USING (((SELECT holds_organization_permission('org.records.manage')) OR (SELECT holds_organization_permission('org.audit.read'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "disposals_insert" ON "disposals" FOR INSERT WITH CHECK (false);--> statement-breakpoint
CREATE POLICY "disposals_records_select" ON "disposals" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "disposals_records_insert" ON "disposals" FOR INSERT TO ofrecord_records WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
GRANT SELECT, INSERT ON "disposals" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "disposals" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "disposals" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER disposals_append_only BEFORE UPDATE OR DELETE ON "disposals" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER disposals_no_truncate BEFORE TRUNCATE ON "disposals" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "held_copies" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "held_copies" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "held_copies_select" ON "held_copies" FOR SELECT USING (false);--> statement-breakpoint
CREATE POLICY "held_copies_insert" ON "held_copies" FOR INSERT WITH CHECK (false);--> statement-breakpoint
CREATE POLICY "held_copies_records_select" ON "held_copies" FOR SELECT TO ofrecord_records USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "held_copies_records_insert" ON "held_copies" FOR INSERT TO ofrecord_records WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
GRANT SELECT, INSERT ON "held_copies" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "held_copies" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "held_copies" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER held_copies_append_only BEFORE UPDATE OR DELETE ON "held_copies" FOR EACH ROW EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
CREATE TRIGGER held_copies_no_truncate BEFORE TRUNCATE ON "held_copies" FOR EACH STATEMENT EXECUTE FUNCTION guard_append_only();--> statement-breakpoint
ALTER TABLE "idempotency_keys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "idempotency_keys" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "idempotency_keys_select" ON "idempotency_keys" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_is_worker()) AND expires_at < now()));--> statement-breakpoint
CREATE POLICY "idempotency_keys_insert" ON "idempotency_keys" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "idempotency_keys_update" ON "idempotency_keys" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "idempotency_keys_delete" ON "idempotency_keys" FOR DELETE USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())) AND (state = 'in_flight' OR expires_at < now())) OR ((SELECT app_is_worker()) AND expires_at < now()));--> statement-breakpoint
REVOKE UPDATE ON "idempotency_keys" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "idempotency_keys" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (state, status, response, sync_id) ON "idempotency_keys" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER idempotency_keys_frozen_columns BEFORE UPDATE ON "idempotency_keys" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('state', 'status', 'response', 'sync_id');--> statement-breakpoint

CREATE TRIGGER access_codes_guard_insert BEFORE INSERT ON "access_codes" FOR EACH ROW EXECUTE FUNCTION access_codes_guard_insert();
CREATE TRIGGER access_codes_guard_update BEFORE UPDATE ON "access_codes" FOR EACH ROW EXECUTE FUNCTION access_codes_guard_update();
CREATE TRIGGER actor_grants_guard_insert BEFORE INSERT ON "actor_grants" FOR EACH ROW EXECUTE FUNCTION actor_grants_guard_insert();
CREATE TRIGGER actor_grants_guard_update BEFORE UPDATE ON "actor_grants" FOR EACH ROW EXECUTE FUNCTION actor_grants_guard_update();
CREATE TRIGGER actors_guard_update BEFORE UPDATE ON "actors" FOR EACH ROW EXECUTE FUNCTION guard_actor_update();
CREATE TRIGGER assignments_participants AFTER INSERT ON "assignments" FOR EACH ROW EXECUTE FUNCTION case_participants_add('case_id', 'assignee_actor_id');
CREATE TRIGGER attribute_values_check_scope AFTER INSERT ON "attribute_values" REFERENCING NEW TABLE AS new_values FOR EACH STATEMENT EXECUTE FUNCTION attribute_values_check_scope();
CREATE TRIGGER attribute_values_check_scope_update AFTER UPDATE ON "attribute_values" REFERENCING NEW TABLE AS new_values FOR EACH STATEMENT EXECUTE FUNCTION attribute_values_check_scope();
CREATE TRIGGER attribute_values_guard_update BEFORE UPDATE ON "attribute_values" FOR EACH ROW EXECUTE FUNCTION attribute_values_guard_update();
CREATE TRIGGER attribute_values_touch_record_closed AFTER UPDATE ON "attribute_values" REFERENCING OLD TABLE AS before NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION records_touch_closed();
CREATE TRIGGER attribute_values_touch_record_set AFTER INSERT ON "attribute_values" REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION records_touch_changed();
CREATE TRIGGER attributes_apply_uniqueness AFTER UPDATE OF is_unique ON "attributes" FOR EACH ROW WHEN ((old.is_unique IS DISTINCT FROM new.is_unique)) EXECUTE FUNCTION attributes_apply_uniqueness();
CREATE TRIGGER audit_packages_guard_update BEFORE UPDATE ON "audit_packages" FOR EACH ROW EXECUTE FUNCTION audit_packages_guard_update();
CREATE TRIGGER case_history_number BEFORE INSERT ON "case_history" FOR EACH ROW EXECUTE FUNCTION case_history_number();
CREATE TRIGGER case_reads_guard_update BEFORE UPDATE ON "case_reads" FOR EACH ROW EXECUTE FUNCTION case_reads_guard_update();
CREATE TRIGGER cases_participants AFTER INSERT ON "cases" FOR EACH ROW EXECUTE FUNCTION case_participants_add('id', 'created_by_actor_id');
CREATE TRIGGER cases_requested_for_participants AFTER INSERT ON "cases" FOR EACH ROW EXECUTE FUNCTION case_requested_for_add();
CREATE TRIGGER chat_cards_assignment_notice AFTER UPDATE OF message_id ON "chat_cards" FOR EACH ROW WHEN (((old.message_id IS NULL) AND (new.message_id IS NOT NULL))) EXECUTE FUNCTION assignment_notices_from_chat();
CREATE TRIGGER check_runs_guard_update BEFORE UPDATE ON "check_runs" FOR EACH ROW EXECUTE FUNCTION check_runs_guard_update();
CREATE TRIGGER check_runs_participants AFTER INSERT ON "check_runs" FOR EACH ROW WHEN (((new.case_id IS NOT NULL) AND (new.setting_in_force = 'decide'::text))) EXECUTE FUNCTION check_runs_participant();
CREATE TRIGGER comments_guard_update BEFORE UPDATE ON "comments" FOR EACH ROW EXECUTE FUNCTION comments_guard_update();
CREATE TRIGGER context_items_hold_update BEFORE UPDATE ON "context_items" FOR EACH ROW EXECUTE FUNCTION context_items_hold_update();
CREATE TRIGGER decisions_guard_update BEFORE UPDATE ON "decisions" FOR EACH ROW EXECUTE FUNCTION decisions_guard_update();
CREATE TRIGGER decisions_participants AFTER INSERT ON "decisions" FOR EACH ROW EXECUTE FUNCTION case_participants_add('case_id', 'actor_id');
CREATE TRIGGER delegations_guard_update BEFORE UPDATE ON "delegations" FOR EACH ROW EXECUTE FUNCTION delegations_guard_update();
CREATE TRIGGER document_versions_guard_update BEFORE UPDATE ON "document_versions" FOR EACH ROW EXECUTE FUNCTION document_versions_guard_update();
CREATE TRIGGER drafts_lifecycle BEFORE UPDATE ON "drafts" FOR EACH ROW EXECUTE FUNCTION drafts_lifecycle();
CREATE TRIGGER external_participants_guard_insert BEFORE INSERT ON "external_participants" FOR EACH ROW EXECUTE FUNCTION external_participants_guard_insert();
CREATE TRIGGER idempotency_keys_guard_update BEFORE UPDATE ON "idempotency_keys" FOR EACH ROW EXECUTE FUNCTION idempotency_keys_guard_update();
CREATE TRIGGER jobs_key_only_cleared BEFORE UPDATE OF key ON "jobs" FOR EACH ROW EXECUTE FUNCTION jobs_key_only_cleared();
CREATE TRIGGER magic_links_guard_update BEFORE UPDATE ON "magic_links" FOR EACH ROW EXECUTE FUNCTION magic_links_guard_update();
CREATE TRIGGER members_guard_update BEFORE UPDATE ON "members" FOR EACH ROW EXECUTE FUNCTION guard_member_update();
CREATE TRIGGER members_keep_an_administrator AFTER UPDATE OF status ON "members" FOR EACH ROW WHEN (((old.status = 'active'::text) AND (new.status <> 'active'::text))) EXECUTE FUNCTION keep_an_administrator();
CREATE TRIGGER notifications_assignment_notice AFTER UPDATE OF sent_at ON "notifications" FOR EACH ROW WHEN (((old.sent_at IS NULL) AND (new.sent_at IS NOT NULL) AND (new.assignment_id IS NOT NULL) AND (new.kind = ANY (ARRAY['assigned'::text, 'reassigned'::text, 'returned'::text, 'resent'::text])))) EXECUTE FUNCTION assignment_notices_from_email();
CREATE TRIGGER notifications_guard_update BEFORE UPDATE ON "notifications" FOR EACH ROW EXECUTE FUNCTION notifications_guard_update();
CREATE TRIGGER organization_settings_guard_join_role BEFORE UPDATE ON "organization_settings" FOR EACH ROW EXECUTE FUNCTION guard_join_role();
CREATE TRIGGER pending_uploads_guard_update BEFORE UPDATE ON "pending_uploads" FOR EACH ROW EXECUTE FUNCTION pending_uploads_guard_update();
CREATE TRIGGER personal_notes_hold_guard BEFORE UPDATE ON "personal_notes" FOR EACH ROW EXECUTE FUNCTION personal_notes_hold_guard();
CREATE TRIGGER projects_guard_update BEFORE UPDATE OF name, archived_at, next_case_number ON "projects" FOR EACH ROW EXECUTE FUNCTION guard_project_update();
CREATE TRIGGER records_guard_archive BEFORE UPDATE OF archived_at ON "records" FOR EACH ROW EXECUTE FUNCTION records_guard_archive();
CREATE TRIGGER records_guard_import BEFORE INSERT ON "records" FOR EACH ROW EXECUTE FUNCTION records_guard_import();
CREATE TRIGGER role_grants_guard_update BEFORE UPDATE ON "role_grants" FOR EACH ROW EXECUTE FUNCTION role_grants_guard_update();
CREATE TRIGGER role_grants_keep_an_administrator AFTER UPDATE OF revoked_at ON "role_grants" FOR EACH ROW WHEN (((old.revoked_at IS NULL) AND (new.revoked_at IS NOT NULL))) EXECUTE FUNCTION keep_an_administrator();
CREATE TRIGGER roles_guard_shape BEFORE INSERT OR UPDATE OF permissions ON "roles" FOR EACH ROW EXECUTE FUNCTION guard_role_shape();
CREATE TRIGGER roles_guard_update BEFORE UPDATE ON "roles" FOR EACH ROW EXECUTE FUNCTION guard_role_update();
CREATE TRIGGER sessions_guard_update BEFORE UPDATE ON "sessions" FOR EACH ROW EXECUTE FUNCTION sessions_guard_update();
CREATE TRIGGER unsent_texts_hold_delete BEFORE DELETE ON "unsent_texts" FOR EACH ROW EXECUTE FUNCTION unsent_texts_hold_delete();
CREATE TRIGGER unsent_texts_hold_update BEFORE UPDATE ON "unsent_texts" FOR EACH ROW EXECUTE FUNCTION unsent_texts_hold_update();

-- The hold guards belong to ofrecord_records, and only their triggers call them. Whoever creates a
-- trigger needs EXECUTE on its function, so the guards stay open to PUBLIC until their triggers
-- exist, and are closed here, inside the same transaction.
SET ROLE ofrecord_records;
REVOKE ALL ON FUNCTION context_items_hold_update() FROM PUBLIC;
REVOKE ALL ON FUNCTION personal_notes_hold_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION unsent_texts_hold_delete() FROM PUBLIC;
REVOKE ALL ON FUNCTION unsent_texts_hold_update() FROM PUBLIC;
RESET ROLE;
