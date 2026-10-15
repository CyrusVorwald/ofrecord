-- Jobs claimed by priority, then time, so background repair waits behind work a person waits on; and a
-- key that merges only waiting work, which unkeys a running job when a newer one is queued behind it
-- (wave 5; DECISIONS.md, "Repairs merge while they wait and run behind what a person waits on").
ALTER TABLE "jobs" ADD COLUMN "priority" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
DROP TRIGGER jobs_frozen_columns ON "jobs";--> statement-breakpoint
GRANT UPDATE (run_at, locked_at, locked_by, attempts, last_error, completed_at, key) ON "jobs" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER jobs_frozen_columns BEFORE UPDATE ON "jobs" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('run_at', 'locked_at', 'locked_by', 'attempts', 'last_error', 'completed_at', 'key');
--> statement-breakpoint
CREATE FUNCTION jobs_key_only_cleared() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF NEW.key IS NOT NULL AND NEW.key IS DISTINCT FROM OLD.key THEN
    RAISE EXCEPTION 'A job''s key is only ever cleared.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER jobs_key_only_cleared BEFORE UPDATE OF key ON "jobs" FOR EACH ROW EXECUTE FUNCTION jobs_key_only_cleared();
