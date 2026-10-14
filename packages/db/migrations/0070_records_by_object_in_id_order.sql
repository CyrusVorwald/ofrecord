-- An object's records in id order (docs/api-surface.md, Data): `list-records` pages an object's
-- records by id, with or without `q`, so the index on the object alone becomes one on the object
-- and the id, which serves the object's foreign key as the old one did.
DROP INDEX "records_object_id_idx";--> statement-breakpoint
CREATE INDEX "records_object_id_id_idx" ON "records" USING btree ("object_id","id");