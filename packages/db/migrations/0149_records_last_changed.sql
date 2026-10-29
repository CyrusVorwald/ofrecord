-- A Record's last change (records-lists 5.5): its `updated_at` moves whenever one of its values is
-- set or closed, so a records list opens last changed first, as the case list does. Values are
-- rows of their own and the Record's row never changed with them, so a statement trigger on
-- `attribute_values` touches each Record a statement wrote, once a statement however many values
-- it wrote (an import's thousands among them); `records_set_updated_at` sets the instant. Run as
-- the writer, under row security, which lets whoever writes a Record's values update its row.
CREATE INDEX "records_object_id_updated_at_id_idx" ON "records" USING btree ("object_id","updated_at","id");--> statement-breakpoint
CREATE FUNCTION records_touch_changed() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
  AS $fn$
BEGIN
  UPDATE records SET updated_at = now()
   WHERE id IN (SELECT DISTINCT record_id FROM changed WHERE record_id IS NOT NULL);
  RETURN NULL;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER attribute_values_touch_record_set AFTER INSERT ON "attribute_values" REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION records_touch_changed();--> statement-breakpoint
CREATE TRIGGER attribute_values_touch_record_closed AFTER UPDATE ON "attribute_values" REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION records_touch_changed();--> statement-breakpoint
-- Every Record's last change so far, from its values: when one was last set or closed.
ALTER TABLE "records" DISABLE TRIGGER records_set_updated_at;--> statement-breakpoint
UPDATE "records" r SET updated_at = GREATEST(r.created_at, (
  SELECT max(GREATEST(v.active_from, COALESCE(v.active_until, v.active_from)))
    FROM attribute_values v WHERE v.record_id = r.id));--> statement-breakpoint
ALTER TABLE "records" ENABLE TRIGGER records_set_updated_at;
