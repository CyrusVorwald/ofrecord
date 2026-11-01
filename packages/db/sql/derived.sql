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

-- The copy for a writer that leaves the flag out refuses nothing itself: a row refused here, before
-- the statement's earlier rows were checked, would be named before them.
CREATE OR REPLACE FUNCTION public.attribute_values_set_enforced_unique()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  NEW.enforced_unique := COALESCE((SELECT is_unique FROM attributes WHERE id = NEW.attribute_id), false);
  RETURN NEW;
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
