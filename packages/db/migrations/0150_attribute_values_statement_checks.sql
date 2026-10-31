-- A value's owner and Attribute checked once a statement, not once a row (eow-b, 29 October). The
-- row-level owner-scope and uniqueness triggers took 1,394 of a 1,527 ms insert of 1,500 values,
-- about 0.9 ms a value: each row read its owner, by a dynamic EXECUTE planned afresh, and its
-- Attribute, each under the session's row security, whose functions ran again for every row. One
-- query over the statement's new rows now reads them all under the same row security and refuses
-- with the same SQLSTATEs and messages, in the rows' order, the owner before the Attribute, as the
-- row triggers did. It runs after the statement, so a row that also breaks a foreign key, a check
-- or a unique index reports that first. `enforced_unique` is written by the writer from the
-- Attribute it joins, and the check refuses a value whose flag is not its Attribute's
-- `is_unique`; a writer that leaves it out (tests, fixtures) still has it copied by the row
-- trigger, which now runs only then and refuses nothing. Three statements the app writes nowhere on
-- this table answer otherwise than the row triggers did: a hidden owner in a data-modifying CTE
-- with RETURNING, or in ON CONFLICT (id) DO UPDATE, is refused by row security's own check (42501)
-- before this one runs, where the row trigger said "cannot be found" (23503); and ON CONFLICT DO
-- NOTHING on an id already there writes nothing and raises nothing. COPY FROM is refused outright
-- under row security (0A000), as before.
ALTER TABLE "attribute_values" ALTER COLUMN "enforced_unique" DROP DEFAULT;--> statement-breakpoint
DROP TRIGGER "attribute_values_owner_scope" ON "attribute_values";--> statement-breakpoint
DROP TRIGGER "attribute_values_set_enforced_unique" ON "attribute_values";--> statement-breakpoint
-- The copy for a writer that leaves the flag out refuses nothing itself: a row refused here, before
-- the statement's earlier rows were checked, would be named before them.
CREATE OR REPLACE FUNCTION attribute_values_set_enforced_unique() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  NEW.enforced_unique := COALESCE((SELECT is_unique FROM attributes WHERE id = NEW.attribute_id), false);
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER "attribute_values_set_enforced_unique" BEFORE INSERT ON "attribute_values" FOR EACH ROW WHEN (NEW.enforced_unique IS NULL) EXECUTE FUNCTION attribute_values_set_enforced_unique();--> statement-breakpoint
CREATE FUNCTION attribute_values_check_scope() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
DECLARE
  -- The first row of the statement, in the order it wrote them, that the row triggers refused: its
  -- owner first (the record when it names one, else the case), then on insert its Attribute. Every
  -- read is under the session's own policies, so an owner or an Attribute it cannot see is not found.
  problem text;
BEGIN
  SELECT p INTO problem FROM (
    SELECT n.at, CASE
      WHEN n.record_id IS NOT NULL AND r.id IS NULL THEN 'record:missing'
      WHEN n.record_id IS NOT NULL AND (n.organization_id IS DISTINCT FROM r.organization_id
                                         OR n.project_id IS DISTINCT FROM r.project_id) THEN 'record:scope'
      WHEN n.record_id IS NULL AND n.case_id IS NOT NULL AND c.id IS NULL THEN 'case:missing'
      WHEN n.record_id IS NULL AND n.case_id IS NOT NULL AND (n.organization_id IS DISTINCT FROM c.organization_id
                                         OR n.project_id IS DISTINCT FROM c.project_id) THEN 'case:scope'
      WHEN TG_OP = 'INSERT' AND a.id IS NULL THEN 'attribute:missing'
      WHEN TG_OP = 'INSERT' AND n.enforced_unique IS DISTINCT FROM a.is_unique THEN 'attribute:unique'
    END AS p
      FROM (SELECT v.*, row_number() OVER () AS at FROM new_values v) n
      LEFT JOIN records r ON r.id = n.record_id
      LEFT JOIN cases c ON n.record_id IS NULL AND c.id = n.case_id
      LEFT JOIN attributes a ON TG_OP = 'INSERT' AND a.id = n.attribute_id
  ) found WHERE p IS NOT NULL ORDER BY at LIMIT 1;
  CASE problem
    WHEN 'record:missing' THEN
      RAISE EXCEPTION 'The record this row belongs to cannot be found.' USING ERRCODE = 'foreign_key_violation';
    WHEN 'record:scope' THEN
      RAISE EXCEPTION 'This row must be in the same organization and project as its record.' USING ERRCODE = 'check_violation';
    WHEN 'case:missing' THEN
      RAISE EXCEPTION 'The case this row belongs to cannot be found.' USING ERRCODE = 'foreign_key_violation';
    WHEN 'case:scope' THEN
      RAISE EXCEPTION 'This row must be in the same organization and project as its case.' USING ERRCODE = 'check_violation';
    WHEN 'attribute:missing' THEN
      RAISE EXCEPTION 'The attribute for this value cannot be found.' USING ERRCODE = 'foreign_key_violation';
    WHEN 'attribute:unique' THEN
      RAISE EXCEPTION 'A value must be unique exactly when its attribute is.' USING ERRCODE = 'check_violation';
    ELSE
      NULL;
  END CASE;
  RETURN NULL;
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION attribute_values_check_scope() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER "attribute_values_check_scope" AFTER INSERT ON "attribute_values" REFERENCING NEW TABLE AS new_values FOR EACH STATEMENT EXECUTE FUNCTION attribute_values_check_scope();--> statement-breakpoint
CREATE TRIGGER "attribute_values_check_scope_update" AFTER UPDATE ON "attribute_values" REFERENCING NEW TABLE AS new_values FOR EACH STATEMENT EXECUTE FUNCTION attribute_values_check_scope();
