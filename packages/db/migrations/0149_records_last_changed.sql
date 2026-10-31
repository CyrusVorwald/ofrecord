-- A Record's last change (records-lists 5.5): its `updated_at` moves whenever one of its values is
-- set or closed, so a records list opens last changed first, as the case list does. Values are
-- rows of their own and the Record's row never changed with them, so a statement trigger on
-- `attribute_values` touches each Record a statement wrote, once a statement however many values
-- it wrote (an import's thousands among them). Run as the writer, under row security, which lets
-- whoever writes a Record's values update its row.
--
-- The instant is the values' own, the latest `active_from` or `active_until` among those the
-- statement wrote, so the live order and the order as of an instant read one clock (review N5);
-- a Record already stamped at or after it is left alone, so closing and then setting a value in one
-- change touches its Record once (S6). The Records are locked in id order before they are touched,
-- so two statements over the same Records never deadlock (N6).
CREATE INDEX "records_object_id_updated_at_id_idx" ON "records" USING btree ("object_id","updated_at","id");--> statement-breakpoint
CREATE FUNCTION records_touch_changed() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
  AS $fn$
BEGIN
  PERFORM 1 FROM records r
    WHERE r.id IN (SELECT DISTINCT c.record_id FROM changed c WHERE c.record_id IS NOT NULL)
    ORDER BY r.id FOR NO KEY UPDATE;
  UPDATE records r SET updated_at = c.at
    FROM (SELECT record_id, max(GREATEST(active_from, COALESCE(active_until, active_from))) AS at
            FROM changed WHERE record_id IS NOT NULL GROUP BY record_id) c
   WHERE r.id = c.record_id AND r.updated_at < c.at;
  RETURN NULL;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER attribute_values_touch_record_set AFTER INSERT ON "attribute_values" REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION records_touch_changed();--> statement-breakpoint
CREATE TRIGGER attribute_values_touch_record_closed AFTER UPDATE ON "attribute_values" REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION records_touch_changed();--> statement-breakpoint
-- `set_updated_at` keeps a Record's `updated_at` that the trigger above set, the values' instant,
-- and only that: a write from a trigger (depth above one), never one a statement sends itself,
-- which still takes now(), as does every other table.
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF TG_TABLE_NAME = 'records' AND pg_trigger_depth() > 1
     AND NEW.updated_at IS DISTINCT FROM OLD.updated_at THEN
    RETURN NEW;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$fn$;--> statement-breakpoint
-- A Record's owner scope is checked when its owner columns change, not on each touch (S6).
DROP TRIGGER records_owner_scope ON "records";--> statement-breakpoint
CREATE TRIGGER records_owner_scope BEFORE INSERT OR UPDATE OF object_id, organization_id, project_id ON "records" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('object_id', 'objects', 'object');--> statement-breakpoint
-- Every Record's last change so far, from its values: when one was last set or closed.
ALTER TABLE "records" DISABLE TRIGGER records_set_updated_at;--> statement-breakpoint
UPDATE "records" r SET updated_at = GREATEST(r.created_at, (
  SELECT max(GREATEST(v.active_from, COALESCE(v.active_until, v.active_from)))
    FROM attribute_values v WHERE v.record_id = r.id));--> statement-breakpoint
ALTER TABLE "records" ENABLE TRIGGER records_set_updated_at;
