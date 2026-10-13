ALTER TABLE "organization_settings" DROP CONSTRAINT "organization_settings_calendar_holidays_check";--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "calendar_closed_days" date[] DEFAULT '{}'::date[] NOT NULL;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_calendar_holidays_check" CHECK ("organization_settings"."calendar_holidays" in ('us_federal', 'us_federal_dc', 'none'));--> statement-breakpoint
-- Wave 4, parity fix C5 (docs/process-definition.md, Deadlines): an Organization's own closed days,
-- and the DC area's holiday set with Inauguration Day.
GRANT UPDATE (calendar_closed_days) ON "organization_settings" TO ofrecord_app;
