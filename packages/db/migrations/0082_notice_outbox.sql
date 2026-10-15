-- A notice's message is staged, sealed, in the transaction that mints its link, and sent after that
-- commits (wave 5; DECISIONS.md, "A notice is sent from its outbox"). Cleared as it is sent or dropped.
ALTER TABLE "notifications" ADD COLUMN "sealed_message" text;--> statement-breakpoint
DROP TRIGGER notifications_frozen_columns ON "notifications";--> statement-breakpoint
GRANT UPDATE (sent_at, dropped_at, drop_reason, provider_message_id, sealed_message) ON "notifications" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER notifications_frozen_columns BEFORE UPDATE ON "notifications" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('sent_at', 'dropped_at', 'drop_reason', 'provider_message_id', 'sealed_message');
