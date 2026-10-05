-- A currency attribute names its currency (packages/db, backfills.ts, attributeCurrencyBackfill).
ALTER TABLE "attributes" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attributes" DISABLE TRIGGER attributes_owner_scope;--> statement-breakpoint
UPDATE "attributes" SET config = config || '{"currency": "USD"}' WHERE type = 'currency' AND NOT config ? 'currency';--> statement-breakpoint
ALTER TABLE "attributes" ENABLE TRIGGER attributes_owner_scope;--> statement-breakpoint
ALTER TABLE "attributes" FORCE ROW LEVEL SECURITY;
