-- Hard and soft bounces told apart (wave 5 fix phase; docs/api-surface.md, Notices): whether a failure is the
-- address's for good, as SES's suppression list judges it, and how many soft ones stand.
ALTER TABLE "delivery_failures" ADD COLUMN "permanent" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "email_addresses" ADD COLUMN "permanent" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "email_addresses" ADD COLUMN "transient_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "email_addresses" ADD CONSTRAINT "email_addresses_transient_check" CHECK ("email_addresses"."transient_failures" >= 0);--> statement-breakpoint
GRANT UPDATE (permanent, transient_failures) ON "email_addresses" TO ofrecord_app;
