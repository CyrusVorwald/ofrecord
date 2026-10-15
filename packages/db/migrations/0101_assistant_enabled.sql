-- Whether the assistant serves an Organization (ADR 0013, section 2; wave 6): null takes the profile's shape.
ALTER TABLE "organization_settings" ADD COLUMN "assistant_enabled" boolean;--> statement-breakpoint
GRANT UPDATE (assistant_enabled) ON "organization_settings" TO ofrecord_app;
