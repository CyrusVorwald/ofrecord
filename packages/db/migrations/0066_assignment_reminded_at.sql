ALTER TABLE "assignments" ADD COLUMN "reminded_at" timestamp with time zone;--> statement-breakpoint
-- Wave 4, parity fix R1 (docs/process-definition.md, Reminders): the reminder job records when it
-- last sent one, so a chain started again after a deadline moved or a block lifted sends none twice.
GRANT UPDATE (reminded_at) ON "assignments" TO ofrecord_app;
