-- The lock order (DECISIONS, the events lock): the history numbering trigger holds its Case
-- FOR NO KEY UPDATE, as a command does, so an event insert under the Organization's events lock,
-- which needs KEY SHARE on the Case it names, never waits on a command waiting for that lock.
-- A notice is written by the System Actor alone (docs/tenancy-and-authorization.md, notifications),
-- rendered by `pnpm --filter @ofrecord/db render notifications`.
CREATE OR REPLACE FUNCTION case_history_number() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $fn$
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
$fn$;--> statement-breakpoint
DROP POLICY "notifications_insert" ON "notifications";--> statement-breakpoint
CREATE POLICY "notifications_insert" ON "notifications" FOR INSERT WITH CHECK (((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) AND ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));
