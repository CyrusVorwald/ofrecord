-- Delivery state per email address, and correcting an External Participant's address (wave 5; docs/data-model.md, Collaboration; docs/api-surface.md, Notices).
CREATE TABLE "email_addresses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"address" text NOT NULL,
	"state" text NOT NULL,
	"failed_at" timestamp with time zone NOT NULL,
	"notification_id" uuid,
	"cleared_at" timestamp with time zone,
	"cleared_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "email_addresses_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "email_addresses_address_unique" UNIQUE("organization_id","address"),
	CONSTRAINT "email_addresses_state_check" CHECK ("email_addresses"."state" in ('bounced', 'blocked', 'complained')),
	CONSTRAINT "email_addresses_address_check" CHECK ("email_addresses"."address" = lower("email_addresses"."address") and length("email_addresses"."address") <= 320),
	CONSTRAINT "email_addresses_cleared_check" CHECK (("email_addresses"."cleared_at" is null) = ("email_addresses"."cleared_by_actor_id" is null))
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_drop_reason_check";--> statement-breakpoint
ALTER TABLE "email_addresses" ADD CONSTRAINT "email_addresses_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_addresses" ADD CONSTRAINT "email_addresses_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_addresses" ADD CONSTRAINT "email_addresses_notification_id_fk" FOREIGN KEY ("organization_id","notification_id") REFERENCES "public"."notifications"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_addresses" ADD CONSTRAINT "email_addresses_cleared_by_actor_id_fk" FOREIGN KEY ("organization_id","cleared_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_drop_reason_check" CHECK ("notifications"."drop_reason" in ('closed', 'not_eligible', 'no_email', 'case_ended', 'comment_deleted', 'not_mentioned', 'read', 'preference', 'digested', 'external_off', 'undeliverable', 'address_suppressed'));--> statement-breakpoint
ALTER TABLE "email_addresses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "email_addresses" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "email_addresses_select" ON "email_addresses" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "email_addresses_insert" ON "email_addresses" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "email_addresses_update" ON "email_addresses" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "email_addresses" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "email_addresses" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (state, failed_at, notification_id, cleared_at, cleared_by_actor_id) ON "email_addresses" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER email_addresses_set_updated_at BEFORE UPDATE ON "email_addresses" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE POLICY "external_participants_update" ON "external_participants" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
GRANT UPDATE (email) ON "external_participants" TO ofrecord_app;
