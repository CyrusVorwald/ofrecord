-- The record id of a reference value, stored as a uuid and indexed over current values, which a
-- Party's Cases seek under row-level security (C7a; docs/data-model.md, Attribute values). Adding a
-- stored column rewrites the table under an exclusive lock, which is brief at today's sizes.
ALTER TABLE "attribute_values" ADD COLUMN "reference_record_id" uuid GENERATED ALWAYS AS ((value->>'record_id')::uuid) STORED;--> statement-breakpoint
CREATE INDEX "attribute_values_current_reference_record_idx" ON "attribute_values" USING btree ("reference_record_id") WHERE "attribute_values"."active_until" is null;--> statement-breakpoint
-- A BEFORE trigger sees a stored generated column as null in NEW, so the frozen-columns guard leaves
-- generated columns out; nothing can write one.
CREATE OR REPLACE FUNCTION guard_frozen_columns() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE
  -- With no arguments TG_ARGV is null, which would hide every change.
  granted text[] := COALESCE(TG_ARGV, '{}')
    || ARRAY(SELECT attname::text FROM pg_attribute WHERE attrelid = TG_RELID AND attgenerated = 's');
BEGIN
  IF (to_jsonb(NEW) - granted) IS DISTINCT FROM (to_jsonb(OLD) - granted) THEN
    IF TG_NARGS = 0 THEN
      RAISE EXCEPTION 'A row of % cannot change.', TG_TABLE_NAME USING ERRCODE = 'check_violation';
    END IF;
    RAISE EXCEPTION 'Only % can change on a row of %.', array_to_string(TG_ARGV, ', '), TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;
