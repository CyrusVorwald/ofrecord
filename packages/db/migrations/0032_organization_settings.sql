-- An Organization's settings, the check ceiling first (docs/data-model.md, Tenancy; docs/assisted-submission.md, The dial and the ceiling).
CREATE TABLE "organization_settings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"checks_ceiling" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "organization_settings_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "organization_settings_organization_id_unique" UNIQUE("organization_id"),
	CONSTRAINT "organization_settings_checks_ceiling_check" CHECK ("organization_settings"."checks_ceiling" in ('off', 'advise', 'require', 'decide'))
);
--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Rendered by `pnpm --filter @ofrecord/db render organization_settings`.
ALTER TABLE "organization_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organization_settings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "organization_settings_select" ON "organization_settings" FOR SELECT USING (organization_id = ANY((SELECT visible_organization_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "organization_settings_insert" ON "organization_settings" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "organization_settings_update" ON "organization_settings" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "organization_settings" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "organization_settings" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (checks_ceiling) ON "organization_settings" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER organization_settings_set_updated_at BEFORE UPDATE ON "organization_settings" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
