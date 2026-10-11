-- Snooze moves from My work to the inbox (ADR 0016): the Assignment snoozes go, and a notice may tell
-- of a decision or a comment on a Case its recipient follows.
ALTER TABLE "assignment_snoozes" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "assignment_snoozes" CASCADE;--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_comment_check";--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_check" CHECK ("notifications"."kind" in ('assigned', 'reassigned', 'returned', 'overdue', 'resent', 'job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_check" CHECK (("notifications"."kind" in ('job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented')) = ("notifications"."assignment_id" is null));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_comment_check" CHECK ("notifications"."kind" not in ('mentioned', 'replied', 'decided', 'commented') or "notifications"."case_id" is not null);