-- A spreadsheet's import into an Object's Records (wave 7, OR-7; docs/data-model.md, Imports). Policies,
-- grants, and the updated_at trigger rendered by `pnpm --filter @ofrecord/db render import_jobs`.
CREATE TABLE "import_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"target" text NOT NULL,
	"object_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"columns" jsonb NOT NULL,
	"rows" jsonb NOT NULL,
	"line_numbers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"row_count" integer NOT NULL,
	"mapping" jsonb NOT NULL,
	"overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"outcome" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"applied_by_actor_id" uuid,
	"applied_at" timestamp with time zone,
	"undo_until" timestamp with time zone,
	"undone_by_actor_id" uuid,
	"undone_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "import_jobs_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "import_jobs_target_check" CHECK ("import_jobs"."target" in ('records')),
	CONSTRAINT "import_jobs_status_check" CHECK ("import_jobs"."status" in ('draft', 'applied', 'undone')),
	CONSTRAINT "import_jobs_applied_check" CHECK (("import_jobs"."status" = 'draft') = ("import_jobs"."applied_at" IS NULL AND "import_jobs"."applied_by_actor_id" IS NULL AND "import_jobs"."undo_until" IS NULL)),
	CONSTRAINT "import_jobs_undone_check" CHECK (("import_jobs"."status" = 'undone') = ("import_jobs"."undone_at" IS NOT NULL AND "import_jobs"."undone_by_actor_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_object_id_fk" FOREIGN KEY ("organization_id","object_id") REFERENCES "public"."objects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_applied_by_actor_id_fk" FOREIGN KEY ("organization_id","applied_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_undone_by_actor_id_fk" FOREIGN KEY ("organization_id","undone_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "import_jobs_object_id_created_at_idx" ON "import_jobs" USING btree ("object_id","created_at");
--> statement-breakpoint
ALTER TABLE "import_jobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "import_jobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "import_jobs_select" ON "import_jobs" FOR SELECT USING ((((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (created_by_actor_id = (SELECT app_actor_id()) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) OR (project_id IS NULL AND EXISTS (SELECT 1 FROM role_grants rg JOIN members m ON m.id = rg.member_id JOIN roles r ON r.id = rg.role_id WHERE m.actor_id = (SELECT app_actor_id()) AND m.status = 'active' AND rg.revoked_at IS NULL AND rg.project_id IS NULL AND rg.organization_id = (SELECT app_organization_id()) AND 'project.write' = ANY(r.permissions)) AND EXISTS (SELECT 1 FROM role_grants rg JOIN members m ON m.id = rg.member_id JOIN roles r ON r.id = rg.role_id WHERE m.actor_id = (SELECT app_actor_id()) AND m.status = 'active' AND rg.revoked_at IS NULL AND rg.project_id IS NULL AND rg.organization_id = (SELECT app_organization_id()) AND 'project.cases.read_all' = ANY(r.permissions))) OR ((project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[])) AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])))) OR (SELECT app_is_worker()));--> statement-breakpoint
CREATE POLICY "import_jobs_insert" ON "import_jobs" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "import_jobs_update" ON "import_jobs" FOR UPDATE USING ((((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (created_by_actor_id = (SELECT app_actor_id()) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) OR (project_id IS NULL AND EXISTS (SELECT 1 FROM role_grants rg JOIN members m ON m.id = rg.member_id JOIN roles r ON r.id = rg.role_id WHERE m.actor_id = (SELECT app_actor_id()) AND m.status = 'active' AND rg.revoked_at IS NULL AND rg.project_id IS NULL AND rg.organization_id = (SELECT app_organization_id()) AND 'project.write' = ANY(r.permissions)) AND EXISTS (SELECT 1 FROM role_grants rg JOIN members m ON m.id = rg.member_id JOIN roles r ON r.id = rg.role_id WHERE m.actor_id = (SELECT app_actor_id()) AND m.status = 'active' AND rg.revoked_at IS NULL AND rg.project_id IS NULL AND rg.organization_id = (SELECT app_organization_id()) AND 'project.cases.read_all' = ANY(r.permissions))) OR ((project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[])) AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])))) OR (SELECT app_is_worker())) WITH CHECK (((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) OR (SELECT app_is_worker()));--> statement-breakpoint
CREATE POLICY "import_jobs_delete" ON "import_jobs" FOR DELETE USING ((SELECT app_is_worker()) AND updated_at < now() - interval '30 days' AND status = 'draft');--> statement-breakpoint
REVOKE UPDATE ON "import_jobs" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "import_jobs" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (rows, mapping, overrides, outcome, status, applied_by_actor_id, applied_at, undo_until, undone_by_actor_id, undone_at, updated_at) ON "import_jobs" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "import_jobs" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER import_jobs_set_updated_at BEFORE UPDATE ON "import_jobs" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
-- An import's Undo archives the Records it created (wave 7, OR-7). The grant is held by a trigger
-- (review S9): a Record is archived only once, never brought back, and only when an applied import
-- of its Object created it, so no other path, nor a bug, archives a record.
GRANT UPDATE (updated_at, archived_at) ON "records" TO ofrecord_app;--> statement-breakpoint
CREATE FUNCTION records_guard_archive() RETURNS trigger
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
  IF NOT EXISTS (
    SELECT 1 FROM import_jobs j
     WHERE j.organization_id = NEW.organization_id AND j.object_id = NEW.object_id AND j.status = 'applied'
       AND j.outcome -> 'rows' @> jsonb_build_array(jsonb_build_object('record_id', NEW.id::text, 'outcome', 'create'))
  ) THEN
    RAISE EXCEPTION 'Only an import''s Undo archives a record, and only one the import created.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER records_guard_archive BEFORE UPDATE OF archived_at ON "records" FOR EACH ROW EXECUTE FUNCTION records_guard_archive();
