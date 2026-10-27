-- Wave 7 daily-work: a delegate is told when someone's decisions become theirs and when they come back early (delegated, delegation_ended, notices with no assignment, D-5); a member's time format and theme, saved as they choose (D-14; theme, owner 24 October).
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_check";--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "time_format" text DEFAULT '24h' NOT NULL;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "theme" text DEFAULT 'system' NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_check" CHECK ("notifications"."kind" in ('assigned', 'reassigned', 'returned', 'overdue', 'resent', 'job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'reminder', 'due_soon', 'meeting_invited', 'view_matched', 'no_one_able', 'export_ready', 'self_reminder', 'received', 'accepted', 'delegated', 'delegation_ended'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_check" CHECK (("notifications"."kind" in ('job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'view_matched', 'meeting_invited', 'no_one_able', 'export_ready', 'self_reminder', 'delegated', 'delegation_ended')) = ("notifications"."assignment_id" is null));--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_time_format_check" CHECK ("members"."time_format" in ('24h', '12h'));--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_theme_check" CHECK ("members"."theme" in ('system', 'light', 'dark'));--> statement-breakpoint
GRANT UPDATE (time_format, theme) ON "members" TO ofrecord_app;
