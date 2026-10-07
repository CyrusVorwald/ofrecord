-- Check runs (A; docs/assisted-submission.md, The run record): insert only, but case_id, set once.
CREATE TABLE "check_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"process_id" uuid NOT NULL,
	"process_version_id" uuid NOT NULL,
	"check_id" text NOT NULL,
	"check_snapshot" jsonb NOT NULL,
	"attached_to" text NOT NULL,
	"moment" text NOT NULL,
	"case_id" uuid,
	"case_requirement_id" uuid,
	"decision_id" uuid,
	"ask_id" text,
	"inputs" jsonb NOT NULL,
	"input_hash" text NOT NULL,
	"questions" jsonb NOT NULL,
	"answers" jsonb,
	"result" text NOT NULL,
	"unavailable_reason" text,
	"confidence" double precision,
	"compared" jsonb,
	"steering_suspected" boolean DEFAULT false NOT NULL,
	"setting_authored" text NOT NULL,
	"setting_in_force" text NOT NULL,
	"threshold" double precision NOT NULL,
	"sampled" boolean DEFAULT false NOT NULL,
	"adapter" text NOT NULL,
	"model_name" text,
	"model_version" text,
	"input_units" integer,
	"output_units" integer,
	"latency_ms" integer,
	"channel" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "check_runs_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "check_runs_attached_to_check" CHECK ("check_runs"."attached_to" in ('form', 'document_type', 'requirement', 'return_ask')),
	CONSTRAINT "check_runs_moment_check" CHECK ("check_runs"."moment" in ('filling', 'upload', 'submit', 'return', 'decide')),
	CONSTRAINT "check_runs_result_check" CHECK ("check_runs"."result" in ('clear', 'concern', 'unsure', 'unavailable')),
	CONSTRAINT "check_runs_unavailable_reason_check" CHECK ("check_runs"."unavailable_reason" in ('timeout', 'model_error', 'no_text', 'input_missing', 'unsupported')),
	CONSTRAINT "check_runs_setting_authored_check" CHECK ("check_runs"."setting_authored" in ('advise', 'require', 'decide')),
	CONSTRAINT "check_runs_setting_in_force_check" CHECK ("check_runs"."setting_in_force" in ('advise', 'require', 'decide')),
	CONSTRAINT "check_runs_input_hash_check" CHECK ("check_runs"."input_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "check_runs_requirement_case_check" CHECK ("check_runs"."case_requirement_id" is null or "check_runs"."case_id" is not null),
	CONSTRAINT "check_runs_ask_check" CHECK (("check_runs"."decision_id" is null and "check_runs"."ask_id" is null) or "check_runs"."attached_to" = 'return_ask'),
	CONSTRAINT "check_runs_unavailable_check" CHECK (("check_runs"."result" = 'unavailable') = ("check_runs"."unavailable_reason" is not null)),
	CONSTRAINT "check_runs_confidence_check" CHECK ("check_runs"."confidence" between 0 and 1),
	CONSTRAINT "check_runs_threshold_check" CHECK ("check_runs"."threshold" between 0 and 1),
	CONSTRAINT "check_runs_counts_check" CHECK ("check_runs"."input_units" >= 0 and "check_runs"."output_units" >= 0 and "check_runs"."latency_ms" >= 0)
);
--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_process_id_fk" FOREIGN KEY ("organization_id","process_id") REFERENCES "public"."processes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_process_version_id_fk" FOREIGN KEY ("organization_id","process_version_id") REFERENCES "public"."process_versions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_case_requirement_id_fk" FOREIGN KEY ("organization_id","case_requirement_id") REFERENCES "public"."case_requirements"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_decision_id_fk" FOREIGN KEY ("organization_id","decision_id") REFERENCES "public"."decisions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "check_runs_case_id_idx" ON "check_runs" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "check_runs_case_requirement_id_idx" ON "check_runs" USING btree ("case_requirement_id");--> statement-breakpoint
CREATE INDEX "check_runs_process_id_idx" ON "check_runs" USING btree ("process_id");--> statement-breakpoint
CREATE INDEX "check_runs_process_version_id_idx" ON "check_runs" USING btree ("process_version_id");--> statement-breakpoint
CREATE INDEX "check_runs_decision_id_idx" ON "check_runs" USING btree ("decision_id");--> statement-breakpoint
CREATE INDEX "check_runs_input_hash_idx" ON "check_runs" USING btree ("input_hash");--> statement-breakpoint
CREATE INDEX "check_runs_created_by_actor_id_created_at_idx" ON "check_runs" USING btree ("created_by_actor_id","created_at");--> statement-breakpoint
-- Rendered by `pnpm --filter @ofrecord/db render check_runs`.
ALTER TABLE "check_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "check_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "check_runs_select" ON "check_runs" FOR SELECT USING ((case_id IS NOT NULL AND (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (case_id IS NULL AND created_by_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "check_runs_insert" ON "check_runs" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "check_runs_update" ON "check_runs" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "check_runs" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "check_runs" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (case_id) ON "check_runs" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER check_runs_owner_scope BEFORE INSERT OR UPDATE ON "check_runs" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'process_id', 'processes', 'process');--> statement-breakpoint
CREATE TRIGGER check_runs_frozen_columns BEFORE UPDATE ON "check_runs" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('case_id');--> statement-breakpoint
-- A run joins its Case once, from null; the frozen-columns guard holds every other column.
CREATE FUNCTION check_runs_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF OLD.case_id IS NOT NULL OR NEW.case_id IS NULL THEN
    RAISE EXCEPTION 'A check run joins a case once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER check_runs_guard_update BEFORE UPDATE ON "check_runs" FOR EACH ROW EXECUTE FUNCTION check_runs_guard_update();
