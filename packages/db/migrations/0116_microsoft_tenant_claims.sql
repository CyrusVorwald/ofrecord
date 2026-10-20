-- An Organization's Microsoft tenant is claimed only through its administrator's consent, one
-- Organization's at a time (static review SB-1), and a person's Microsoft connection keeps the
-- account's tenant and object id (SB-6, SB-2). A tenant typed before proves nothing, so it is cleared.
ALTER TABLE "organization_settings" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "organization_settings" SET "teams_tenant_id" = NULL WHERE "teams_tenant_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "organization_settings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_connections" ADD COLUMN "subject" text;--> statement-breakpoint
ALTER TABLE "account_connections" ADD COLUMN "tenant_id" text;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "teams_tenant_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "teams_tenant_claimed_by_actor_id" uuid;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "teams_tenant_state_nonce" text;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_teams_tenant_claimed_by_actor_id_fk" FOREIGN KEY ("organization_id","teams_tenant_claimed_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "organization_settings_teams_tenant_unique" ON "organization_settings" USING btree ("teams_tenant_id") WHERE "organization_settings"."teams_tenant_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_teams_tenant_state_nonce_unique" UNIQUE("teams_tenant_state_nonce");--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_teams_tenant_claim_check" CHECK (("organization_settings"."teams_tenant_id" IS NULL) = ("organization_settings"."teams_tenant_claimed_at" IS NULL) AND ("organization_settings"."teams_tenant_id" IS NULL) = ("organization_settings"."teams_tenant_claimed_by_actor_id" IS NULL));--> statement-breakpoint
REVOKE UPDATE ON "organization_settings" FROM ofrecord_app;--> statement-breakpoint
GRANT UPDATE (checks_ceiling, profile_ceiling_seen, calendar_time_zone, calendar_working_days, calendar_holidays, calendar_closed_days, reminder_first_after_days, reminder_every_days, reminder_warn_before_days, reminder_max, meeting_capture, meeting_ai, meeting_capture_rules, meeting_notice_text, meeting_acknowledgement, assistant_enabled, calendar_reading, teams_tenant_id, teams_tenant_claimed_at, teams_tenant_claimed_by_actor_id, teams_tenant_state_nonce, case_mailbox) ON "organization_settings" TO ofrecord_app;
