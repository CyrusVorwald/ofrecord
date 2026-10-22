-- Self-serve sign-up (wave 7, OWN-2; DECISIONS.md, Self-serve sign-up; docs/security.md): the sealed
-- sign-up that made an Organization, once only, and the keys its limits count (identity, mailbox,
-- domain), on the Organization's own settings row, so the limits are counted from real rows, in the
-- transaction that makes one. Written once at creation; no grant lets the app update them.
ALTER TABLE "organization_settings" ADD COLUMN "sign_up_id" uuid;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "sign_up_identity" text;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "sign_up_mailbox" text;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "sign_up_domain" text;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_sign_up_id_unique" UNIQUE("sign_up_id");--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_sign_up_check" CHECK (("organization_settings"."sign_up_id" IS NULL) = ("organization_settings"."sign_up_identity" IS NULL) AND ("organization_settings"."sign_up_id" IS NULL) = ("organization_settings"."sign_up_mailbox" IS NULL));