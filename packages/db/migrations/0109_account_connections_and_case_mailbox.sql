ALTER TABLE "calendar_connections" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "calendar_connections" CASCADE;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "case_mailbox" text;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_case_mailbox_check" CHECK ("organization_settings"."case_mailbox" ~ '^[a-z0-9._%-]{1,64}@[a-z0-9.-]{1,253}$');--> statement-breakpoint
CREATE TABLE "account_connections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"purpose" text NOT NULL,
	"account" text NOT NULL,
	"token_sealed" text,
	"scopes" text[] NOT NULL,
	"state_nonce" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "account_connections_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "account_connections_state_nonce_unique" UNIQUE("state_nonce"),
	CONSTRAINT "account_connections_provider_check" CHECK ("account_connections"."provider" in ('microsoft', 'google')),
	CONSTRAINT "account_connections_purpose_check" CHECK ("account_connections"."purpose" in ('calendar', 'context')),
	CONSTRAINT "account_connections_owner_check" CHECK ("account_connections"."actor_id" = "account_connections"."created_by_actor_id"),
	CONSTRAINT "account_connections_token_check" CHECK (("account_connections"."revoked_at" is null) = ("account_connections"."token_sealed" is not null)),
	CONSTRAINT "account_connections_account_length_check" CHECK (length("account_connections"."account") between 1 and 320)
);
--> statement-breakpoint
ALTER TABLE "account_connections" ADD CONSTRAINT "account_connections_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_connections" ADD CONSTRAINT "account_connections_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_connections" ADD CONSTRAINT "account_connections_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "account_connections_live_unique" ON "account_connections" USING btree ("organization_id","actor_id","provider","purpose") WHERE "account_connections"."revoked_at" is null;--> statement-breakpoint
ALTER TABLE "account_connections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_connections" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "account_connections_select" ON "account_connections" FOR SELECT USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "account_connections_insert" ON "account_connections" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "account_connections_update" ON "account_connections" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "account_connections" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "account_connections" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (account, token_sealed, scopes, revoked_at) ON "account_connections" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER account_connections_set_updated_at BEFORE UPDATE ON "account_connections" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
REVOKE UPDATE ON "organization_settings" FROM ofrecord_app;--> statement-breakpoint
GRANT UPDATE (checks_ceiling, profile_ceiling_seen, calendar_time_zone, calendar_working_days, calendar_holidays, calendar_closed_days, reminder_first_after_days, reminder_every_days, reminder_warn_before_days, reminder_max, meeting_capture, meeting_ai, meeting_capture_rules, meeting_notice_text, meeting_acknowledgement, assistant_enabled, calendar_reading, teams_tenant_id, case_mailbox) ON "organization_settings" TO ofrecord_app;--> statement-breakpoint
