-- A reader's favourite Views and their subscriptions to Views, and the notice a subscription sends
-- (wave 6; docs/data-model.md, Collaboration). Rendered policies below by
-- `pnpm --filter @ofrecord/db render view_favourites view_subscriptions`.
CREATE TABLE "view_favourites" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"view_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "view_favourites_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "view_favourites_reader_view_unique" UNIQUE("organization_id","actor_id","view_id")
);
--> statement-breakpoint
CREATE TABLE "view_subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"view_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "view_subscriptions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "view_subscriptions_reader_view_unique" UNIQUE("organization_id","actor_id","view_id")
);
--> statement-breakpoint
ALTER TABLE "notification_preferences" DROP CONSTRAINT "notification_preferences_kind_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_held_check";--> statement-breakpoint
ALTER TABLE "view_favourites" ADD CONSTRAINT "view_favourites_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_favourites" ADD CONSTRAINT "view_favourites_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_favourites" ADD CONSTRAINT "view_favourites_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_favourites" ADD CONSTRAINT "view_favourites_view_id_fk" FOREIGN KEY ("organization_id","view_id") REFERENCES "public"."views"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_favourites" ADD CONSTRAINT "view_favourites_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_subscriptions" ADD CONSTRAINT "view_subscriptions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_subscriptions" ADD CONSTRAINT "view_subscriptions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_subscriptions" ADD CONSTRAINT "view_subscriptions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_subscriptions" ADD CONSTRAINT "view_subscriptions_view_id_fk" FOREIGN KEY ("organization_id","view_id") REFERENCES "public"."views"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "view_subscriptions" ADD CONSTRAINT "view_subscriptions_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "view_favourites_view_id_idx" ON "view_favourites" USING btree ("view_id");--> statement-breakpoint
CREATE INDEX "view_favourites_project_id_idx" ON "view_favourites" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "view_subscriptions_view_id_idx" ON "view_subscriptions" USING btree ("view_id");--> statement-breakpoint
CREATE INDEX "view_subscriptions_project_id_idx" ON "view_subscriptions" USING btree ("project_id");--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_kind_check" CHECK ("notification_preferences"."kind" in ('mentioned', 'replied', 'decided', 'commented', 'checks_ceiling_raised', 'view_matched'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_check" CHECK ("notifications"."kind" in ('assigned', 'reassigned', 'returned', 'overdue', 'resent', 'job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'reminder', 'due_soon', 'view_matched'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_check" CHECK (("notifications"."kind" in ('job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'view_matched')) = ("notifications"."assignment_id" is null));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_held_check" CHECK (not "notifications"."held" or "notifications"."kind" in ('mentioned', 'replied', 'decided', 'commented', 'checks_ceiling_raised', 'view_matched'));--> statement-breakpoint
ALTER TABLE "view_favourites" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "view_favourites" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "view_favourites_select" ON "view_favourites" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
CREATE POLICY "view_favourites_insert" ON "view_favourites" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "view_favourites_update" ON "view_favourites" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "view_favourites_delete" ON "view_favourites" FOR DELETE USING ((actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
REVOKE UPDATE ON "view_favourites" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "view_favourites" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (position) ON "view_favourites" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER view_favourites_owner_scope BEFORE INSERT OR UPDATE ON "view_favourites" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('view_id', 'views', 'view');--> statement-breakpoint
CREATE TRIGGER view_favourites_set_updated_at BEFORE UPDATE ON "view_favourites" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "view_subscriptions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "view_subscriptions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "view_subscriptions_select" ON "view_subscriptions" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
CREATE POLICY "view_subscriptions_insert" ON "view_subscriptions" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "view_subscriptions_delete" ON "view_subscriptions" FOR DELETE USING ((actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "view_subscriptions" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER view_subscriptions_owner_scope BEFORE INSERT OR UPDATE ON "view_subscriptions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('view_id', 'views', 'view');--> statement-breakpoint
CREATE TRIGGER view_subscriptions_set_updated_at BEFORE UPDATE ON "view_subscriptions" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
