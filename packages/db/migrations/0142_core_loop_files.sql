-- Wave 7 core-loop slice 2: a file's name on the Version that binds it (quality I-5), backfilled from
-- its File; where an uploaded file's document type came from on its Evidence; an upload reserved for a
-- new case's form, read once its bytes arrive; and where an intake value came from.
ALTER TABLE "evidence" ADD COLUMN "type_source" text;--> statement-breakpoint
ALTER TABLE "evidence" ADD COLUMN "type_check_run_id" uuid;--> statement-breakpoint
ALTER TABLE "evidence" ADD COLUMN "upload_id" uuid;--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN "original_name" text;--> statement-breakpoint
ALTER TABLE "document_versions" DISABLE TRIGGER USER;--> statement-breakpoint
UPDATE "document_versions" v SET "original_name" = f."original_name" FROM "files" f WHERE f."id" = v."file_id";--> statement-breakpoint
ALTER TABLE "document_versions" ENABLE TRIGGER USER;--> statement-breakpoint
ALTER TABLE "document_versions" ALTER COLUMN "original_name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD COLUMN "purpose" text;--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD COLUMN "original_name" text;--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD COLUMN "sha256" text;--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD COLUMN "read_size" bigint;--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD COLUMN "read_text" text;--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD COLUMN "read_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "form_responses" ADD COLUMN "value_sources" jsonb;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_type_source_check" CHECK ("evidence"."type_source" in ('only_type', 'file_name', 'check', 'person'));--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_type_check_run_check" CHECK ("evidence"."type_check_run_id" is null or "evidence"."type_source" = 'check');--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD CONSTRAINT "pending_uploads_purpose_check" CHECK ("pending_uploads"."purpose" in ('intake'));--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD CONSTRAINT "pending_uploads_read_check" CHECK (("pending_uploads"."read_at" is null) = ("pending_uploads"."sha256" is null));--> statement-breakpoint
-- A reserved upload is read once and an intake upload's expiry moves with its kept draft (wave 7):
-- the new columns' update grant and set-once guard, as `pnpm --filter @ofrecord/db render pending_uploads` prints them.
REVOKE UPDATE ON "pending_uploads" FROM ofrecord_app;--> statement-breakpoint
GRANT UPDATE (confirmed_at, expires_at, sha256, read_size, read_text, read_at) ON "pending_uploads" TO ofrecord_app;--> statement-breakpoint
DROP TRIGGER "pending_uploads_frozen_columns" ON "pending_uploads";--> statement-breakpoint
CREATE TRIGGER pending_uploads_frozen_columns BEFORE UPDATE ON "pending_uploads" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('confirmed_at', 'expires_at', 'sha256', 'read_size', 'read_text', 'read_at');
--> statement-breakpoint
-- An upload is confirmed once and read once; only a new case's upload not yet added is kept longer.
CREATE OR REPLACE FUNCTION pending_uploads_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at
     AND (OLD.confirmed_at IS NOT NULL OR NEW.confirmed_at IS NULL) THEN
    RAISE EXCEPTION 'An upload is confirmed once.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.read_at IS NOT NULL AND (NEW.read_at, NEW.sha256, NEW.read_size, NEW.read_text)
     IS DISTINCT FROM (OLD.read_at, OLD.sha256, OLD.read_size, OLD.read_text) THEN
    RAISE EXCEPTION 'An upload is read once.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.expires_at IS DISTINCT FROM OLD.expires_at
     AND (OLD.purpose IS DISTINCT FROM 'intake' OR OLD.confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Only an upload a new case''s form holds is kept longer.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;
