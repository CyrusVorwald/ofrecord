-- Snoozes (docs/data-model.md, Collaboration): a Member hides an open Assignment of their My work until a
-- time, unless it falls overdue first. One row per Assignment and Actor, its own alone, read by the
-- System Actor's job that resurfaces it; only `snoozed_until_at` and `cleared_at` change. Rendered by
-- `pnpm --filter @ofrecord/db render assignment_snoozes`.
CREATE TABLE "assignment_snoozes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"assignment_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"snoozed_until_at" timestamp with time zone NOT NULL,
	"cleared_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "assignment_snoozes_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "assignment_snoozes_assignment_id_actor_id_unique" UNIQUE("assignment_id","actor_id")
);
--> statement-breakpoint
ALTER TABLE "assignment_snoozes" ADD CONSTRAINT "assignment_snoozes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_snoozes" ADD CONSTRAINT "assignment_snoozes_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_snoozes" ADD CONSTRAINT "assignment_snoozes_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_snoozes" ADD CONSTRAINT "assignment_snoozes_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_snoozes" ADD CONSTRAINT "assignment_snoozes_assignment_id_fk" FOREIGN KEY ("organization_id","assignment_id") REFERENCES "public"."assignments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_snoozes" ADD CONSTRAINT "assignment_snoozes_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_snoozes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assignment_snoozes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "assignment_snoozes_select" ON "assignment_snoozes" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
CREATE POLICY "assignment_snoozes_insert" ON "assignment_snoozes" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "assignment_snoozes_update" ON "assignment_snoozes" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "assignment_snoozes" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "assignment_snoozes" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (snoozed_until_at, cleared_at) ON "assignment_snoozes" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER assignment_snoozes_owner_scope BEFORE INSERT OR UPDATE ON "assignment_snoozes" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('assignment_id', 'assignments', 'assignment');--> statement-breakpoint
CREATE TRIGGER assignment_snoozes_set_updated_at BEFORE UPDATE ON "assignment_snoozes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
