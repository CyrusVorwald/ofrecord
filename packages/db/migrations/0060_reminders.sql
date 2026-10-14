ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_check";--> statement-breakpoint
ALTER TABLE "assignments" ADD COLUMN "reminders_sent" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "assignments" ADD COLUMN "reminders_max" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "reminder_first_after_days" integer;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "reminder_every_days" integer;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "reminder_warn_before_days" integer;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "reminder_max" integer;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_reminders_check" CHECK ("assignments"."reminders_sent" >= 0 and "assignments"."reminders_max" >= 0);--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_check" CHECK ("notifications"."kind" in ('assigned', 'reassigned', 'returned', 'overdue', 'resent', 'job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'reminder', 'due_soon'));--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_reminders_together" CHECK (num_nulls("organization_settings"."reminder_first_after_days", "organization_settings"."reminder_every_days", "organization_settings"."reminder_warn_before_days", "organization_settings"."reminder_max") IN (0, 4));--> statement-breakpoint
-- The service writes the default reminders and counts each reminder sent (docs/data-model.md, "Grants for the application role").
GRANT UPDATE (reminder_first_after_days, reminder_every_days, reminder_warn_before_days, reminder_max) ON "organization_settings" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (reminders_sent, reminders_max) ON "assignments" TO ofrecord_app;
