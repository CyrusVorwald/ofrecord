ALTER TABLE "members" ADD COLUMN "single_key_shortcuts" boolean DEFAULT true NOT NULL;--> statement-breakpoint
GRANT UPDATE (single_key_shortcuts) ON "members" TO ofrecord_app;