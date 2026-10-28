-- An import's matching (records-lists part 4): what a row whose name matches a Record already
-- there does while no unique Attribute is mapped (`on_match`, skipped by default), a version every
-- change to the plan bumps so an apply proves it applies the plan its importer saw, the columns'
-- Attributes as their headers named them, a draft set aside by its importer (owner, 28 October),
-- restorable until the worker deletes it a day after, and an import applied in the background
-- (`applying_at`, `apply_error`), whose importer an `import_done` notice tells (review R2-S4).
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_check";--> statement-breakpoint
ALTER TABLE "import_jobs" ADD COLUMN "on_match" text DEFAULT 'skip' NOT NULL;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD COLUMN "plan_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD COLUMN "auto_mapping" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD COLUMN "applying_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD COLUMN "apply_error" text;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD COLUMN "discarded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD COLUMN "discarded_by_actor_id" uuid;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_discarded_by_actor_id_fk" FOREIGN KEY ("organization_id","discarded_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_check" CHECK ("notifications"."kind" in ('assigned', 'reassigned', 'returned', 'overdue', 'resent', 'job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'reminder', 'due_soon', 'meeting_invited', 'view_matched', 'no_one_able', 'export_ready', 'import_done', 'self_reminder', 'received', 'accepted', 'delegated', 'delegation_ended'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_check" CHECK (("notifications"."kind" in ('job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'view_matched', 'meeting_invited', 'no_one_able', 'export_ready', 'import_done', 'self_reminder', 'delegated', 'delegation_ended')) = ("notifications"."assignment_id" is null));--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_on_match_check" CHECK ("import_jobs"."on_match" in ('skip', 'update', 'create'));--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_discarded_check" CHECK (("import_jobs"."discarded_at" IS NULL) = ("import_jobs"."discarded_by_actor_id" IS NULL) AND ("import_jobs"."discarded_at" IS NULL OR "import_jobs"."status" = 'draft'));--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_applying_check" CHECK ("import_jobs"."applying_at" IS NULL OR "import_jobs"."status" = 'draft');--> statement-breakpoint
GRANT UPDATE (on_match, plan_version, discarded_at, discarded_by_actor_id, applying_at, apply_error) ON "import_jobs" TO ofrecord_app;--> statement-breakpoint
-- The worker deletes a draft its importer discarded a day ago, as well as one untouched for 30 days.
DROP POLICY "import_jobs_delete" ON "import_jobs";--> statement-breakpoint
CREATE POLICY "import_jobs_delete" ON "import_jobs" FOR DELETE USING (((SELECT app_is_worker()) AND updated_at < now() - interval '30 days' AND status = 'draft') OR ((SELECT app_is_worker()) AND status = 'draft' AND discarded_at < now() - interval '1 day'));
