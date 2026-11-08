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

-- A brief changes only while it is drafting: once it ended, no column changes, whatever the role, the
-- owner included (quality F-7).
CREATE OR REPLACE FUNCTION public.case_briefs_lifecycle()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.status <> 'drafting' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    RAISE EXCEPTION 'A % brief does not change.', OLD.status USING ERRCODE = 'check_violation';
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

-- A turn changes only while it is running: once it ended, no column changes, whatever the role, the
-- owner included (quality F-1).
CREATE OR REPLACE FUNCTION public.conversation_turns_lifecycle()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF OLD.status <> 'running' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    RAISE EXCEPTION 'A % turn does not change.', OLD.status USING ERRCODE = 'check_violation';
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
