ALTER TABLE "cases" ADD COLUMN "calendar" jsonb;--> statement-breakpoint
-- Recomputing open deadlines moves a case onto the Organization's calendar (docs/data-model.md, "Grants for the application role").
GRANT UPDATE (calendar) ON "cases" TO ofrecord_app;
