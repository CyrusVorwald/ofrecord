-- A Project's single audit watch (docs/data-model.md, Tenancy and actors; docs/public-records-plan.md,
-- The setting and the watch): at most one per Project, naming the Audit year Process of the same
-- Project and whether the System starts each subrecipient's next Audit year. Read across the Project,
-- the System's bound session included; set, changed, and deleted, which turns the watch off, by
-- whoever manages the Project. Rendered by `pnpm --filter @ofrecord/db render project_audit_watches`.
CREATE TABLE "project_audit_watches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"process_id" uuid NOT NULL,
	"starts_cases" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "project_audit_watches_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "project_audit_watches_project_id_unique" UNIQUE("project_id")
);
--> statement-breakpoint
ALTER TABLE "project_audit_watches" ADD CONSTRAINT "project_audit_watches_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_audit_watches" ADD CONSTRAINT "project_audit_watches_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_audit_watches" ADD CONSTRAINT "project_audit_watches_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_audit_watches" ADD CONSTRAINT "project_audit_watches_process_id_fk" FOREIGN KEY ("organization_id","process_id") REFERENCES "public"."processes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_audit_watches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "project_audit_watches" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "project_audit_watches_select" ON "project_audit_watches" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "project_audit_watches_insert" ON "project_audit_watches" FOR INSERT WITH CHECK (project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[]) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "project_audit_watches_update" ON "project_audit_watches" FOR UPDATE USING (project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[]) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[]) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "project_audit_watches_delete" ON "project_audit_watches" FOR DELETE USING (project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[]) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
REVOKE UPDATE ON "project_audit_watches" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "project_audit_watches" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (process_id, starts_cases) ON "project_audit_watches" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER project_audit_watches_owner_scope BEFORE INSERT OR UPDATE ON "project_audit_watches" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('process_id', 'processes', 'process');--> statement-breakpoint
CREATE TRIGGER project_audit_watches_set_updated_at BEFORE UPDATE ON "project_audit_watches" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
