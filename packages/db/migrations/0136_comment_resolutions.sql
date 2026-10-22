-- Resolving a comment thread (wave 7, CMP-6): each resolve and reopen of a thread's first comment, append-only,
-- so its state as of an instant is the newest row by then. Read as its Comment is; written by anyone
-- who may write on its subject. Policies rendered by `pnpm --filter @ofrecord/db render comment_resolutions`.
CREATE TABLE "comment_resolutions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"case_id" uuid,
	"record_id" uuid,
	"comment_id" uuid NOT NULL,
	"resolved" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "comment_resolutions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "comment_resolutions_subject_check" CHECK (("comment_resolutions"."case_id" is not null) <> ("comment_resolutions"."record_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "comment_resolutions" ADD CONSTRAINT "comment_resolutions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_resolutions" ADD CONSTRAINT "comment_resolutions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_resolutions" ADD CONSTRAINT "comment_resolutions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_resolutions" ADD CONSTRAINT "comment_resolutions_comment_id_fk" FOREIGN KEY ("organization_id","comment_id") REFERENCES "public"."comments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_resolutions" ADD CONSTRAINT "comment_resolutions_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_resolutions" ADD CONSTRAINT "comment_resolutions_record_id_fk" FOREIGN KEY ("organization_id","record_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comment_resolutions_comment_id_created_at_idx" ON "comment_resolutions" USING btree ("comment_id","created_at");--> statement-breakpoint
ALTER TABLE "comment_resolutions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "comment_resolutions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "comment_resolutions_select" ON "comment_resolutions" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[]) OR record_id IN (SELECT id FROM records)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "comment_resolutions_insert" ON "comment_resolutions" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND (comment_id, COALESCE(case_id, record_id)) IN (SELECT c.id, COALESCE(c.case_id, c.record_id) FROM comments c WHERE c.parent_comment_id IS NULL) AND ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "comment_resolutions" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "comment_resolutions" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "comment_resolutions" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER comment_resolutions_owner_scope BEFORE INSERT OR UPDATE ON "comment_resolutions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('comment_id', 'comments', 'comment');--> statement-breakpoint
CREATE TRIGGER comment_resolutions_frozen_columns BEFORE UPDATE ON "comment_resolutions" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns();
