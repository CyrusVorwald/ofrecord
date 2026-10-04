ALTER TABLE "cases" ADD COLUMN "title" text;--> statement-breakpoint
-- Every earlier Case takes its Record's display name (packages/db, backfills.ts, caseTitleBackfill).
ALTER TABLE "cases" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attribute_values" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attributes" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" DISABLE TRIGGER cases_set_updated_at;--> statement-breakpoint
ALTER TABLE "cases" DISABLE TRIGGER cases_owner_scope;--> statement-breakpoint
UPDATE "cases" c
   SET title = COALESCE((SELECT btrim(regexp_replace(v.value #>> '{}', '\s+', ' ', 'g'))
                           FROM "attribute_values" v JOIN "attributes" a ON a.id = v.attribute_id
                          WHERE v.record_id = c.record_id AND v.case_id IS NULL AND a.type = 'text'
                            AND a.object_id IS NOT NULL AND v.active_until IS NULL
                            AND jsonb_typeof(v.value) = 'string' AND v.value #>> '{}' ~ '\S'
                          ORDER BY v.attribute_id, v.ordinal LIMIT 1), 'Case ' || c.number)
 WHERE c.title IS NULL;--> statement-breakpoint
ALTER TABLE "cases" ENABLE TRIGGER cases_set_updated_at;--> statement-breakpoint
ALTER TABLE "cases" ENABLE TRIGGER cases_owner_scope;--> statement-breakpoint
ALTER TABLE "cases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attribute_values" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attributes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" ALTER COLUMN "title" SET NOT NULL;--> statement-breakpoint
GRANT UPDATE (process_version_id, version, final_state, ended_at, title) ON "cases" TO ofrecord_app;
