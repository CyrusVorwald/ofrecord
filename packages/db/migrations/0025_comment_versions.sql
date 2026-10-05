-- Every body a comment has had is a version, its first included; mentions and replies are noticed (docs/data-model.md, comments and notifications).
CREATE TABLE "comment_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"case_id" uuid,
	"record_id" uuid,
	"comment_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "comment_versions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "comment_versions_subject_check" CHECK (("comment_versions"."case_id" is not null) <> ("comment_versions"."record_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_drop_reason_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_check";--> statement-breakpoint
ALTER TABLE "comment_versions" ADD CONSTRAINT "comment_versions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_versions" ADD CONSTRAINT "comment_versions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_versions" ADD CONSTRAINT "comment_versions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_versions" ADD CONSTRAINT "comment_versions_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_versions" ADD CONSTRAINT "comment_versions_record_id_fk" FOREIGN KEY ("organization_id","record_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_versions" ADD CONSTRAINT "comment_versions_comment_id_fk" FOREIGN KEY ("organization_id","comment_id") REFERENCES "public"."comments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comment_versions_comment_id_created_at_idx" ON "comment_versions" USING btree ("comment_id","created_at");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_comment_check" CHECK ("notifications"."kind" not in ('mentioned', 'replied') or "notifications"."case_id" is not null);--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_check" CHECK ("notifications"."kind" in ('assigned', 'reassigned', 'returned', 'overdue', 'resent', 'job_failed', 'invited', 'mentioned', 'replied'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_drop_reason_check" CHECK ("notifications"."drop_reason" in ('closed', 'not_eligible', 'no_email', 'case_ended', 'comment_deleted', 'not_mentioned'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_check" CHECK (("notifications"."kind" in ('job_failed', 'invited', 'mentioned', 'replied')) = ("notifications"."assignment_id" is null));--> statement-breakpoint
-- Each comment written before now has had one body, its first, with the comment's own id and time.
ALTER TABLE "comments" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
INSERT INTO "comment_versions" (id, organization_id, project_id, case_id, record_id, comment_id, body, created_at, created_by_actor_id)
SELECT id, organization_id, project_id, case_id, record_id, id, body, created_at, author_actor_id FROM "comments";--> statement-breakpoint
ALTER TABLE "comments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Rendered by `pnpm --filter @ofrecord/db render comment_versions`.
ALTER TABLE "comment_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "comment_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "comment_versions_select" ON "comment_versions" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[]) OR record_id IN (SELECT id FROM records)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "comment_versions_insert" ON "comment_versions" FOR INSERT WITH CHECK (created_by_actor_id = app_actor_id() AND comment_id IN (SELECT c.id FROM comments c WHERE c.author_actor_id = app_actor_id() AND c.deleted_at IS NULL AND c.case_id IS NOT DISTINCT FROM comment_versions.case_id AND c.record_id IS NOT DISTINCT FROM comment_versions.record_id) AND ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "comment_versions" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "comment_versions" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER comment_versions_owner_scope BEFORE INSERT OR UPDATE ON "comment_versions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('comment_id', 'comments', 'comment');
