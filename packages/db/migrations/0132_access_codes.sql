-- Access codes (wave 7; docs/data-model.md, Collaboration; docs/security.md, the access code): the
-- code an External Participant enters before their emailed page shows a Requirement that asks for
-- one, kept as its scrypt hash only, one current row per Case and participant, read as its Case;
-- a Decision made with one records `participant_link_code`, and an ask whose code is not set yet is
-- held (`access_code_unset`). A notice keeps the subject it was sent with, which later notices in its
-- thread reply to (docs/api-surface.md, Notices).
-- Policies rendered by `pnpm --filter @ofrecord/db render access_codes`; the guards below keep a
-- code an External Participant's and its tries, lock, and replacement moving one way.
CREATE TABLE "access_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"locked_at" timestamp with time zone,
	"replaced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "access_codes_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "access_codes_attempts_check" CHECK ("access_codes"."failed_attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "decisions" DROP CONSTRAINT "decisions_identification_method_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_drop_reason_check";--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "subject" text;--> statement-breakpoint
ALTER TABLE "access_codes" ADD CONSTRAINT "access_codes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_codes" ADD CONSTRAINT "access_codes_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_codes" ADD CONSTRAINT "access_codes_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_codes" ADD CONSTRAINT "access_codes_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_codes" ADD CONSTRAINT "access_codes_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "access_codes_case_id_idx" ON "access_codes" USING btree ("case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "access_codes_current_unique" ON "access_codes" USING btree ("case_id","actor_id") WHERE "access_codes"."replaced_at" is null;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_identification_method_check" CHECK ("decisions"."identification_method" in ('signed_in', 'email_link', 'email_link_signed_in', 'participant_link', 'participant_link_code', 'chat_connected', 'chat_same_tenant', 'api_token', 'check', 'system', 'agent', 'app'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_drop_reason_check" CHECK ("notifications"."drop_reason" in ('closed', 'not_eligible', 'no_email', 'case_ended', 'comment_deleted', 'not_mentioned', 'read', 'preference', 'digested', 'external_off', 'undeliverable', 'address_suppressed', 'access_code_unset'));--> statement-breakpoint
ALTER TABLE "access_codes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "access_codes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "access_codes_select" ON "access_codes" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "access_codes_insert" ON "access_codes" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "access_codes_update" ON "access_codes" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "access_codes" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "access_codes" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (failed_attempts, locked_at, replaced_at) ON "access_codes" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "access_codes" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER access_codes_owner_scope BEFORE INSERT OR UPDATE ON "access_codes" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER access_codes_frozen_columns BEFORE UPDATE ON "access_codes" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('failed_attempts', 'locked_at', 'replaced_at');--> statement-breakpoint
GRANT UPDATE (sent_at, dropped_at, drop_reason, provider_message_id, sealed_message, subject) ON "notifications" TO ofrecord_app;--> statement-breakpoint
DROP TRIGGER notifications_frozen_columns ON "notifications";--> statement-breakpoint
CREATE TRIGGER notifications_frozen_columns BEFORE UPDATE ON "notifications" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('sent_at', 'dropped_at', 'drop_reason', 'provider_message_id', 'sealed_message', 'subject');--> statement-breakpoint
CREATE FUNCTION access_codes_guard_insert() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actors a WHERE a.id = NEW.actor_id AND a.kind = 'external_participant') THEN
    RAISE EXCEPTION 'An access code is an external participant''s.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER access_codes_guard_insert BEFORE INSERT ON "access_codes" FOR EACH ROW EXECUTE FUNCTION access_codes_guard_insert();--> statement-breakpoint
-- A wrong try only counts up, a lock and a replacement are set once and stay.
CREATE FUNCTION access_codes_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $fn$
BEGIN
  IF NEW.failed_attempts < OLD.failed_attempts THEN
    RAISE EXCEPTION 'An access code''s wrong tries only count up.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.locked_at IS NOT NULL AND NEW.locked_at IS DISTINCT FROM OLD.locked_at THEN
    RAISE EXCEPTION 'A locked access code stays locked.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.replaced_at IS NOT NULL AND NEW.replaced_at IS DISTINCT FROM OLD.replaced_at THEN
    RAISE EXCEPTION 'A replaced access code stays replaced.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER access_codes_guard_update BEFORE UPDATE ON "access_codes" FOR EACH ROW EXECUTE FUNCTION access_codes_guard_update();
