-- The profile's check ceiling an Organization was last told of, and the notice that tells it (A;
-- docs/assisted-submission.md, Privacy and data handling; docs/deployment-profiles.md, Checks per shape).
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_check";--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "profile_ceiling_seen" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_check" CHECK ("notifications"."kind" in ('assigned', 'reassigned', 'returned', 'overdue', 'resent', 'job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_check" CHECK (("notifications"."kind" in ('job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised')) = ("notifications"."assignment_id" is null));--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_profile_ceiling_seen_check" CHECK ("organization_settings"."profile_ceiling_seen" in ('off', 'advise', 'require', 'decide'));--> statement-breakpoint
GRANT UPDATE (profile_ceiling_seen) ON "organization_settings" TO ofrecord_app;--> statement-breakpoint
-- The worker reads every Organization and its settings, to tell each of a raised profile ceiling;
-- rendered by `pnpm --filter @ofrecord/db render organizations organization_settings`.
DROP POLICY "organizations_select" ON "organizations";--> statement-breakpoint
CREATE POLICY "organizations_select" ON "organizations" FOR SELECT USING (id = (SELECT app_organization_id()) OR (slug = NULLIF(current_setting('app.organization_slug', true), '') AND (SELECT app_actor_id()) IS NULL) OR (SELECT app_is_worker()));--> statement-breakpoint
DROP POLICY "organization_settings_select" ON "organization_settings";--> statement-breakpoint
CREATE POLICY "organization_settings_select" ON "organization_settings" FOR SELECT USING (organization_id = ANY((SELECT visible_organization_ids())::uuid[]) OR (SELECT app_is_worker()));
