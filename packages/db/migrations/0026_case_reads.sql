-- How far each Member has read a Case's comments, and a mention or reply notice dropped once read (docs/data-model.md, Collaboration).
CREATE TABLE "case_reads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"read_through" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "case_reads_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "case_reads_case_id_actor_id_unique" UNIQUE("case_id","actor_id")
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_drop_reason_check";--> statement-breakpoint
DROP INDEX "comments_case_id_idx";--> statement-breakpoint
ALTER TABLE "case_reads" ADD CONSTRAINT "case_reads_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reads" ADD CONSTRAINT "case_reads_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reads" ADD CONSTRAINT "case_reads_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reads" ADD CONSTRAINT "case_reads_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reads" ADD CONSTRAINT "case_reads_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comments_author_actor_id_case_id_idx" ON "comments" USING btree ("author_actor_id","case_id");--> statement-breakpoint
CREATE INDEX "comments_case_id_created_at_idx" ON "comments" USING btree ("case_id","created_at");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_drop_reason_check" CHECK ("notifications"."drop_reason" in ('closed', 'not_eligible', 'no_email', 'case_ended', 'comment_deleted', 'not_mentioned', 'read'));--> statement-breakpoint
-- Rendered by `pnpm --filter @ofrecord/db render case_reads`.
ALTER TABLE "case_reads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_reads" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "case_reads_select" ON "case_reads" FOR SELECT USING ((actor_id = app_actor_id() AND (organization_id = session_organization_id())) OR (app_actor_id() = (SELECT system_actor_id FROM organizations WHERE id = session_organization_id()) AND (organization_id = session_organization_id())));--> statement-breakpoint
CREATE POLICY "case_reads_insert" ON "case_reads" FOR INSERT WITH CHECK (actor_id = app_actor_id() AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = session_organization_id()));--> statement-breakpoint
CREATE POLICY "case_reads_update" ON "case_reads" FOR UPDATE USING (actor_id = app_actor_id() AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = session_organization_id())) WITH CHECK (actor_id = app_actor_id() AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "case_reads" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "case_reads" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (read_through) ON "case_reads" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER case_reads_owner_scope BEFORE INSERT OR UPDATE ON "case_reads" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER case_reads_set_updated_at BEFORE UPDATE ON "case_reads" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
