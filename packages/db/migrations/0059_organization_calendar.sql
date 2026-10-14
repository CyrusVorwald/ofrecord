ALTER TABLE "organization_settings" ADD COLUMN "calendar_time_zone" text;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "calendar_working_days" smallint[];--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "calendar_holidays" text;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_calendar_holidays_check" CHECK ("organization_settings"."calendar_holidays" in ('us_federal', 'none'));--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_calendar_together" CHECK (("organization_settings"."calendar_time_zone" IS NULL) = ("organization_settings"."calendar_working_days" IS NULL) AND ("organization_settings"."calendar_time_zone" IS NULL) = ("organization_settings"."calendar_holidays" IS NULL));--> statement-breakpoint
-- The service writes the calendar (docs/data-model.md, "Grants for the application role").
GRANT UPDATE (calendar_time_zone, calendar_working_days, calendar_holidays) ON "organization_settings" TO ofrecord_app;
--> statement-breakpoint
-- A calendar change moves the deadlines of open Assignments with their Requirements.
GRANT UPDATE (due_at) ON "assignments" TO ofrecord_app;
