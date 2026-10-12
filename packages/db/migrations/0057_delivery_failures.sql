-- Delivery failures (docs/api-surface.md, Notices; docs/data-model.md, Collaboration): a notice that
-- did not reach its person, named as DocuSign names its failures, one row per notice and failure and
-- one unopened per Assignment and person, append-only and read as its Case. An emailed link records
-- the first time its page opened (opened_at), so a link never opened before it expired is reported; a
-- send the provider refused at once is dropped as undeliverable.
-- Policies rendered by `pnpm --filter @ofrecord/db render delivery_failures`; magic_links gains the
-- column's grant and its frozen-columns trigger again.
CREATE TABLE "delivery_failures" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"assignment_id" uuid NOT NULL,
	"notification_id" uuid,
	"magic_link_id" uuid,
	"actor_id" uuid NOT NULL,
	"failure" text NOT NULL,
	"raised_requirement_id" text,
	"said" text DEFAULT '' NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "delivery_failures_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "delivery_failures_failure_check" CHECK ("delivery_failures"."failure" in ('bounced', 'blocked', 'complained', 'unopened')),
	CONSTRAINT "delivery_failures_subject_check" CHECK (("delivery_failures"."failure" = 'unopened') = ("delivery_failures"."notification_id" is null)),
	CONSTRAINT "delivery_failures_said_check" CHECK (length("delivery_failures"."said") <= 500)
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_drop_reason_check";--> statement-breakpoint
ALTER TABLE "magic_links" ADD COLUMN "opened_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "delivery_failures" ADD CONSTRAINT "delivery_failures_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_failures" ADD CONSTRAINT "delivery_failures_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_failures" ADD CONSTRAINT "delivery_failures_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_failures" ADD CONSTRAINT "delivery_failures_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_failures" ADD CONSTRAINT "delivery_failures_assignment_id_fk" FOREIGN KEY ("organization_id","assignment_id") REFERENCES "public"."assignments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_failures" ADD CONSTRAINT "delivery_failures_notification_id_fk" FOREIGN KEY ("organization_id","notification_id") REFERENCES "public"."notifications"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_failures" ADD CONSTRAINT "delivery_failures_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delivery_failures_case_id_idx" ON "delivery_failures" USING btree ("case_id");--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_failures_notification_unique" ON "delivery_failures" USING btree ("notification_id","failure") WHERE "delivery_failures"."notification_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_failures_unopened_unique" ON "delivery_failures" USING btree ("assignment_id","actor_id") WHERE "delivery_failures"."failure" = 'unopened';--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_drop_reason_check" CHECK ("notifications"."drop_reason" in ('closed', 'not_eligible', 'no_email', 'case_ended', 'comment_deleted', 'not_mentioned', 'read', 'preference', 'digested', 'external_off', 'undeliverable'));--> statement-breakpoint
ALTER TABLE "delivery_failures" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "delivery_failures" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "delivery_failures_select" ON "delivery_failures" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "delivery_failures_insert" ON "delivery_failures" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "delivery_failures" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "delivery_failures" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER delivery_failures_owner_scope BEFORE INSERT OR UPDATE ON "delivery_failures" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'assignment_id', 'assignments', 'assignment');--> statement-breakpoint
GRANT UPDATE (opened_at) ON "magic_links" TO ofrecord_app;--> statement-breakpoint
DROP TRIGGER magic_links_frozen_columns ON "magic_links";--> statement-breakpoint
CREATE TRIGGER magic_links_frozen_columns BEFORE UPDATE ON "magic_links" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('used_at', 'revoked_at', 'opened_at');
--> statement-breakpoint
-- A link opened stays opened, as a used one stays used.
CREATE OR REPLACE FUNCTION magic_links_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF OLD.used_at IS NOT NULL AND NEW.used_at IS DISTINCT FROM OLD.used_at THEN
    RAISE EXCEPTION 'A used link stays used.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'A revoked link stays revoked.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.opened_at IS NOT NULL AND NEW.opened_at IS DISTINCT FROM OLD.opened_at THEN
    RAISE EXCEPTION 'An opened link stays opened.' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.used_at IS NULL AND NEW.used_at IS NOT NULL AND (OLD.revoked_at IS NOT NULL OR NEW.used_at > OLD.expires_at) THEN
    RAISE EXCEPTION 'A revoked or expired link cannot be used.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;
