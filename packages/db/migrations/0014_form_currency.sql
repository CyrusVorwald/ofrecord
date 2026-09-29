-- A currency field names its currency (packages/db, backfills.ts, formCurrencyBackfill).
ALTER TABLE "form_versions" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "forms" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "form_versions" v
   SET schema = jsonb_set(v.schema, '{fields}', (
         SELECT jsonb_agg(CASE WHEN f->>'type' = 'currency' AND NOT f ? 'currency' THEN f || '{"currency": "USD"}' ELSE f END ORDER BY n)
         FROM jsonb_array_elements(v.schema->'fields') WITH ORDINALITY AS t(f, n)))
 WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(v.schema->'fields') AS t(f) WHERE f->>'type' = 'currency' AND NOT f ? 'currency');--> statement-breakpoint
ALTER TABLE "form_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "forms" FORCE ROW LEVEL SECURITY;
