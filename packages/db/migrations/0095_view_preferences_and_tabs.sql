-- A reader's own display of a list, and Views pinned as tabs on a Process's or a Record's page
-- (wave 6; docs/data-model.md, Collaboration). Rendered policies below by
-- `pnpm --filter @ofrecord/db render view_preferences view_tabs`.
CREATE TABLE "view_preferences" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"view_key" text NOT NULL,
	"display" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"filter" jsonb,
	"insight" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "view_preferences_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "view_preferences_reader_list_unique" UNIQUE("organization_id","actor_id","project_id","view_key"),
	CONSTRAINT "view_preferences_view_key_check" CHECK ("view_preferences"."view_key" ~ '^(view:[0-9a-f-]{36}|builtin:[a-z_-]{1,40})$')
);
--> statement-breakpoint
CREATE TABLE "view_tabs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"view_id" uuid NOT NULL,
	"source" text NOT NULL,
	"process_id" uuid,
	"record_id" uuid,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "view_tabs_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "view_tabs_source_check" CHECK ("view_tabs"."source" in ('process', 'record')),
	CONSTRAINT "view_tabs_page_check" CHECK (("view_tabs"."source" = 'process' and "view_tabs"."process_id" is not null and "view_tabs"."record_id" is null) or ("view_tabs"."source" = 'record' and "view_tabs"."record_id" is not null and "view_tabs"."process_id" is null))
);
--> statement-breakpoint
ALTER TABLE "view_preferences" ADD CONSTRAINT "view_preferences_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_preferences" ADD CONSTRAINT "view_preferences_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_preferences" ADD CONSTRAINT "view_preferences_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_preferences" ADD CONSTRAINT "view_preferences_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_tabs" ADD CONSTRAINT "view_tabs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_tabs" ADD CONSTRAINT "view_tabs_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_tabs" ADD CONSTRAINT "view_tabs_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_tabs" ADD CONSTRAINT "view_tabs_view_id_fk" FOREIGN KEY ("organization_id","view_id") REFERENCES "public"."views"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_tabs" ADD CONSTRAINT "view_tabs_process_id_fk" FOREIGN KEY ("organization_id","process_id") REFERENCES "public"."processes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_tabs" ADD CONSTRAINT "view_tabs_record_id_fk" FOREIGN KEY ("organization_id","record_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "view_preferences_project_id_idx" ON "view_preferences" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "view_tabs_view_process_unique" ON "view_tabs" USING btree ("view_id","process_id") WHERE "view_tabs"."process_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "view_tabs_view_record_unique" ON "view_tabs" USING btree ("view_id","record_id") WHERE "view_tabs"."record_id" is not null;--> statement-breakpoint
CREATE INDEX "view_tabs_process_id_idx" ON "view_tabs" USING btree ("process_id");--> statement-breakpoint
CREATE INDEX "view_tabs_record_id_idx" ON "view_tabs" USING btree ("record_id");--> statement-breakpoint
CREATE INDEX "view_tabs_project_id_idx" ON "view_tabs" USING btree ("project_id");--> statement-breakpoint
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
CREATE TRIGGER view_tabs_owner_scope BEFORE INSERT OR UPDATE ON "view_tabs" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('view_id', 'views', 'view');--> statement-breakpoint
CREATE TRIGGER view_tabs_set_updated_at BEFORE UPDATE ON "view_tabs" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
