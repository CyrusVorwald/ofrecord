CREATE TABLE "object_namings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"object_id" uuid NOT NULL,
	"attribute_id" uuid,
	"active_from" timestamp with time zone NOT NULL,
	"active_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "object_namings_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "object_namings_interval_check" CHECK ("object_namings"."active_until" is null or "object_namings"."active_until" >= "object_namings"."active_from")
);
--> statement-breakpoint
ALTER TABLE "view_preferences" DROP CONSTRAINT "view_preferences_view_key_check";--> statement-breakpoint
ALTER TABLE "objects" ADD COLUMN "title_attribute_id" uuid;--> statement-breakpoint
ALTER TABLE "object_namings" ADD CONSTRAINT "object_namings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_namings" ADD CONSTRAINT "object_namings_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_namings" ADD CONSTRAINT "object_namings_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_namings" ADD CONSTRAINT "object_namings_object_id_fk" FOREIGN KEY ("organization_id","object_id") REFERENCES "public"."objects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_namings" ADD CONSTRAINT "object_namings_attribute_id_fk" FOREIGN KEY ("organization_id","attribute_id") REFERENCES "public"."attributes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "object_namings_object_id_active_from_idx" ON "object_namings" USING btree ("object_id","active_from");--> statement-breakpoint
ALTER TABLE "view_preferences" ADD CONSTRAINT "view_preferences_view_key_check" CHECK ("view_preferences"."view_key" ~ '^(view:[0-9a-f-]{36}|builtin:[a-z_-]{1,40}|records:[0-9a-f-]{36})$');--> statement-breakpoint
-- An Object's admin chooses the Attribute that names its Records (grants.ts, objects).
GRANT UPDATE (title_attribute_id) ON "objects" TO ofrecord_app;--> statement-breakpoint
-- Row security and grants for the dated naming choices (grants.ts, object_namings).
ALTER TABLE "object_namings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "object_namings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "object_namings_select" ON "object_namings" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "object_namings_insert" ON "object_namings" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "object_namings_update" ON "object_namings" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "object_namings" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "object_namings" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (active_until) ON "object_namings" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "object_namings" TO ofrecord_records;
