ALTER TABLE "draft_events" DROP CONSTRAINT "draft_events_kind_check";--> statement-breakpoint
ALTER TABLE "import_jobs" ADD COLUMN "undoing_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD COLUMN "undo_error" text;--> statement-breakpoint
ALTER TABLE "records" ADD COLUMN "import_id" uuid;--> statement-breakpoint
CREATE INDEX "records_import_id_idx" ON "records" USING btree ("import_id") WHERE "records"."import_id" is not null;--> statement-breakpoint
ALTER TABLE "draft_events" ADD CONSTRAINT "draft_events_kind_check" CHECK ("draft_events"."kind" in ('made', 'edited', 'reviewed_again', 'sent', 'discarded', 'restored', 'superseded'));--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_undoing_check" CHECK ("import_jobs"."undoing_at" IS NULL OR "import_jobs"."status" = 'applied');--> statement-breakpoint
-- A background Undo is marked on its import as a background apply is (wave 7, eow-c C10).
GRANT UPDATE (undoing_at, undo_error) ON "import_jobs" TO ofrecord_app;--> statement-breakpoint
-- eow-c backfill: records.import_id
-- The import that made each Record (C10), so the archive guard below reads one import by key, not
-- every applied import's whole outcome for each Record it archives. Those made so far, from their
-- imports' outcomes. Row security binds the owner too, so it is lifted on every table the backfill
-- writes or reads, as 0147 lifts it (final review C2; eow-c review M1).
ALTER TABLE "records" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "import_jobs" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "records" DISABLE TRIGGER records_set_updated_at;--> statement-breakpoint
UPDATE "records" r SET import_id = j.id
  FROM "import_jobs" j, jsonb_array_elements(j.outcome -> 'rows') e
 WHERE j.status IN ('applied', 'undone') AND e ->> 'outcome' = 'create'
   AND (e ->> 'record_id')::uuid = r.id AND j.object_id = r.object_id
   AND j.organization_id = r.organization_id AND r.import_id IS NULL;--> statement-breakpoint
ALTER TABLE "records" ENABLE TRIGGER records_set_updated_at;--> statement-breakpoint
ALTER TABLE "import_jobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "records" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- eow-c backfill end
-- Only an import's Undo archives a Record, once, and only one that import made (0134, review S9),
-- now read by the Record's own `import_id`: one key lookup a Record, however large the import.
CREATE OR REPLACE FUNCTION records_guard_archive() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
  AS $fn$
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
$fn$;--> statement-breakpoint
-- A Record names the import that made it only as that import is applied (eow-c review 5): by the
-- import's own importer, while it is a draft, into its own Object. So no other write names an import
-- on a Record it then has an Undo archive; the application may never change the column after.
CREATE FUNCTION records_guard_import() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
  AS $fn$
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
$fn$;--> statement-breakpoint
CREATE TRIGGER records_guard_import BEFORE INSERT ON "records" FOR EACH ROW EXECUTE FUNCTION records_guard_import();--> statement-breakpoint
-- A Record's last change is on one clock, the values' (C28): the touch the values' trigger makes
-- keeps its instant (0149), and an archive takes the instant it was archived at, the Undo's, as
-- its values' closes are stamped. Whatever a statement writes to `updated_at` itself is ignored,
-- as on every table, which otherwise takes now().
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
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
$fn$;--> statement-breakpoint
-- A resolved Draft never changes again (0084, static review A9), but for one: a discard is undone
-- while it is held (wave 7, eow-c C8), its Draft back to open as it was, before its outcome is
-- written. The service holds the window (`UNDO_HOLD_MS`); the database holds that a Draft whose
-- discard is counted is never open again.
CREATE OR REPLACE FUNCTION drafts_lifecycle() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF OLD.status = 'discarded' AND NEW.status = 'open'
     AND (NEW.amended_input, NEW.provenance, NEW.base_version, NEW.result)
         IS NOT DISTINCT FROM (OLD.amended_input, OLD.provenance, OLD.base_version, OLD.result)
     AND NEW.resolved_at IS NULL AND NEW.resolved_by_actor_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM draft_outcomes o WHERE o.draft_id = OLD.id) THEN
    RETURN NEW;
  END IF;
  IF OLD.status <> 'open' AND (NEW.status, NEW.amended_input, NEW.provenance, NEW.base_version, NEW.result)
       IS DISTINCT FROM (OLD.status, OLD.amended_input, OLD.provenance, OLD.base_version, OLD.result) THEN
    RAISE EXCEPTION 'A % draft does not change.', OLD.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
-- eow-c backfill: actor_grants project.export
-- An App granted an audit package operation holds `project.export` with it, which a package of
-- several cases needs (C5; `bulkPermissions`): each live Installation granted one gains it in each
-- of its Projects, once. Row security is lifted on every table the backfill reads or writes, as
-- 0147 lifts it on roles (eow-c review M1).
ALTER TABLE "actor_grants" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "installations" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "permission_rules" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organizations" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- The grant's own checks read its Actor and its Project.
ALTER TABLE "actors" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "projects" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
INSERT INTO "actor_grants" (id, organization_id, actor_id, permission, project_id, created_at, created_by_actor_id)
SELECT gen_random_uuid(), i.organization_id, i.actor_id, 'project.export', p.project_id, now(), o.system_actor_id
  FROM "installations" i
  JOIN "organizations" o ON o.id = i.organization_id
  CROSS JOIN LATERAL unnest(i.project_ids) AS p(project_id)
 WHERE i.uninstalled_at IS NULL
   AND EXISTS (
     SELECT 1 FROM "permission_rules" r
      WHERE r.installation_id = i.id AND NOT r.removed
        AND r.version = (SELECT max(r2.version) FROM "permission_rules" r2 WHERE r2.rule_id = r.rule_id)
        AND r.operations && ARRAY['generate-cases-audit-package', 'get-audit-package']::text[])
   AND NOT EXISTS (
     SELECT 1 FROM "actor_grants" g
      WHERE g.actor_id = i.actor_id AND g.project_id = p.project_id
        AND g.permission = 'project.export' AND g.revoked_at IS NULL);--> statement-breakpoint
ALTER TABLE "projects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "actors" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organizations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "permission_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "installations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "actor_grants" FORCE ROW LEVEL SECURITY;
-- eow-c backfill end
