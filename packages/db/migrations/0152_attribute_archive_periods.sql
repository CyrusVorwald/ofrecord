CREATE TABLE "attribute_archive_periods" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"attribute_id" uuid NOT NULL,
	"archived_from" timestamp with time zone NOT NULL,
	"archived_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "attribute_archive_periods_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "attribute_archive_periods_interval_check" CHECK ("attribute_archive_periods"."archived_until" is null or "attribute_archive_periods"."archived_until" >= "attribute_archive_periods"."archived_from")
);
--> statement-breakpoint
ALTER TABLE "attribute_archive_periods" ADD CONSTRAINT "attribute_archive_periods_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_archive_periods" ADD CONSTRAINT "attribute_archive_periods_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_archive_periods" ADD CONSTRAINT "attribute_archive_periods_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attribute_archive_periods" ADD CONSTRAINT "attribute_archive_periods_attribute_id_fk" FOREIGN KEY ("organization_id","attribute_id") REFERENCES "public"."attributes"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attribute_archive_periods_attribute_id_archived_from_idx" ON "attribute_archive_periods" USING btree ("attribute_id","archived_from");--> statement-breakpoint
CREATE UNIQUE INDEX "attribute_archive_periods_attribute_id_unique" ON "attribute_archive_periods" USING btree ("attribute_id") WHERE "attribute_archive_periods"."archived_until" is null;--> statement-breakpoint
-- Row security and grants for the archive periods (grants.ts, attribute_archive_periods).
ALTER TABLE "attribute_archive_periods" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attribute_archive_periods" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "attribute_archive_periods_select" ON "attribute_archive_periods" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "attribute_archive_periods_insert" ON "attribute_archive_periods" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "attribute_archive_periods_update" ON "attribute_archive_periods" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "attribute_archive_periods" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "attribute_archive_periods" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (archived_until) ON "attribute_archive_periods" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "attribute_archive_periods" TO ofrecord_records;--> statement-breakpoint
-- Each Attribute archived before periods were kept opens its period at its archive (final review
-- M1). Migrations run as the owner, whom forced row security binds too, so it is lifted around the
-- backfill and put back (final review C2).
ALTER TABLE "attributes" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attribute_archive_periods" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
INSERT INTO "attribute_archive_periods" (id, organization_id, project_id, attribute_id, archived_from, created_at, created_by_actor_id)
SELECT encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3) FROM 1 FOR 6), 52, 1), 53, 1), 'hex')::uuid, organization_id, project_id, id, archived_at, archived_at, created_by_actor_id
  FROM "attributes" WHERE archived_at IS NOT NULL;--> statement-breakpoint
ALTER TABLE "attribute_archive_periods" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attributes" FORCE ROW LEVEL SECURITY;
