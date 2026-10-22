-- Inbox and My work polish (wave 7, p2-inbox). A Member's automatic reminders share one inbox group,
-- `reminders:<actor id>` (IW-2, ADR 0012): on deploy, every automatic reminder already stored moves
-- out of its case's group into it, where no state is kept yet, so their history shows once as one
-- unread Reminders row (review N3). A Member's own reminder about a Case, one per Case and Member
-- (`case_reminders`, IW-7), comes due as a `self_reminder` notice told in the Inbox alone
-- (`inbox_only`). Policies rendered by `pnpm --filter @ofrecord/db render case_reminders`.
CREATE TABLE "case_reminders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"remind_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "case_reminders_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "case_reminders_case_id_actor_id_unique" UNIQUE("case_id","actor_id")
);
--> statement-breakpoint
ALTER TABLE "inbox_states" DROP CONSTRAINT "inbox_states_group_key_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_drop_reason_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_check";--> statement-breakpoint
ALTER TABLE "case_reminders" ADD CONSTRAINT "case_reminders_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reminders" ADD CONSTRAINT "case_reminders_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reminders" ADD CONSTRAINT "case_reminders_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reminders" ADD CONSTRAINT "case_reminders_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_reminders" ADD CONSTRAINT "case_reminders_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "case_reminders_actor_id_remind_at_idx" ON "case_reminders" USING btree ("actor_id","remind_at");--> statement-breakpoint
ALTER TABLE "inbox_states" ADD CONSTRAINT "inbox_states_group_key_check" CHECK ("inbox_states"."group_key" ~ '^(case|notice|reminders):[0-9a-f-]{36}$');--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_check" CHECK ("notifications"."kind" in ('assigned', 'reassigned', 'returned', 'overdue', 'resent', 'job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'reminder', 'due_soon', 'meeting_invited', 'view_matched', 'no_one_able', 'export_ready', 'self_reminder'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_drop_reason_check" CHECK ("notifications"."drop_reason" in ('closed', 'not_eligible', 'no_email', 'case_ended', 'comment_deleted', 'not_mentioned', 'read', 'preference', 'digested', 'external_off', 'undeliverable', 'address_suppressed', 'access_code_unset', 'inbox_only'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_check" CHECK (("notifications"."kind" in ('job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'view_matched', 'meeting_invited', 'no_one_able', 'export_ready', 'self_reminder')) = ("notifications"."assignment_id" is null));--> statement-breakpoint
ALTER TABLE "case_reminders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_reminders" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "case_reminders_select" ON "case_reminders" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
CREATE POLICY "case_reminders_insert" ON "case_reminders" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "case_reminders_update" ON "case_reminders" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "case_reminders_delete" ON "case_reminders" FOR DELETE USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
REVOKE UPDATE ON "case_reminders" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "case_reminders" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (remind_at) ON "case_reminders" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "case_reminders" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER case_reminders_owner_scope BEFORE INSERT OR UPDATE ON "case_reminders" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER case_reminders_set_updated_at BEFORE UPDATE ON "case_reminders" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
