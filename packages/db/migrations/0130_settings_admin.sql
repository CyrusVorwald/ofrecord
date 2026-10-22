CREATE TABLE "exports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"filters" jsonb NOT NULL,
	"as_of" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"failure_reason" text,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"left_out" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"file_id" uuid,
	"sha256" text,
	"size_bytes" bigint,
	"ready_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "exports_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "exports_kind_check" CHECK ("exports"."kind" in ('organization', 'audit_log')),
	CONSTRAINT "exports_status_check" CHECK ("exports"."status" in ('queued', 'building', 'ready', 'failed', 'expired')),
	CONSTRAINT "exports_filters_check" CHECK (jsonb_typeof("exports"."filters") = 'object'),
	CONSTRAINT "exports_left_out_check" CHECK (jsonb_typeof("exports"."left_out") = 'array'),
	CONSTRAINT "exports_failure_reason_check" CHECK (("exports"."status" = 'failed') = ("exports"."failure_reason" is not null)),
	CONSTRAINT "exports_ready_check" CHECK (("exports"."status" in ('ready', 'expired')) = ("exports"."file_id" is not null and "exports"."sha256" is not null and "exports"."ready_at" is not null and "exports"."expires_at" is not null)),
	CONSTRAINT "exports_sha256_check" CHECK ("exports"."sha256" is null or "exports"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_check";--> statement-breakpoint
ALTER TABLE "audit_packages" ADD COLUMN "export_id" uuid;--> statement-breakpoint
ALTER TABLE "audit_events" ADD COLUMN "affected_actor_id" uuid;--> statement-breakpoint
ALTER TABLE "exports" ADD CONSTRAINT "exports_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exports" ADD CONSTRAINT "exports_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exports" ADD CONSTRAINT "exports_file_id_fk" FOREIGN KEY ("organization_id","file_id") REFERENCES "public"."files"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "exports_organization_id_created_at_idx" ON "exports" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "exports_file_id_idx" ON "exports" USING btree ("file_id");--> statement-breakpoint
CREATE UNIQUE INDEX "exports_one_organization_unique" ON "exports" USING btree ("organization_id") WHERE "exports"."kind" = 'organization' and "exports"."status" in ('queued', 'building');--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_export_id_fk" FOREIGN KEY ("organization_id","export_id") REFERENCES "public"."exports"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_affected_fk" FOREIGN KEY ("organization_id","affected_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_packages_export_id_idx" ON "audit_packages" USING btree ("export_id");--> statement-breakpoint
CREATE INDEX "audit_events_organization_id_actor_id_occurred_at_idx" ON "audit_events" USING btree ("organization_id","actor_id","occurred_at");--> statement-breakpoint
CREATE INDEX "audit_events_affected_actor_id_idx" ON "audit_events" USING btree ("affected_actor_id");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_check" CHECK ("notifications"."kind" in ('assigned', 'reassigned', 'returned', 'overdue', 'resent', 'job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'reminder', 'due_soon', 'meeting_invited', 'view_matched', 'no_one_able', 'export_ready'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_check" CHECK (("notifications"."kind" in ('job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'view_matched', 'meeting_invited', 'no_one_able', 'export_ready')) = ("notifications"."assignment_id" is null));--> statement-breakpoint
-- Exports (wave 7, SET-X6 and SA-3), rendered from grants.ts and policies.ts (pnpm --filter @ofrecord/db render exports).
ALTER TABLE "exports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "exports" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "exports_select" ON "exports" FOR SELECT USING ((created_by_actor_id = (SELECT app_actor_id()) OR (SELECT holds_organization_permission('org.audit.read'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "exports_insert" ON "exports" FOR INSERT WITH CHECK ((SELECT holds_organization_permission('org.audit.read')) AND created_by_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "exports_update" ON "exports" FOR UPDATE USING ((created_by_actor_id = (SELECT app_actor_id()) OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) AND (SELECT holds_organization_permission('org.audit.read')) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((created_by_actor_id = (SELECT app_actor_id()) OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) AND (SELECT holds_organization_permission('org.audit.read')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "exports" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "exports" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (status, failure_reason, counts, left_out, file_id, sha256, size_bytes, ready_at, expires_at) ON "exports" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT ON "exports" TO ofrecord_records;--> statement-breakpoint
CREATE TRIGGER exports_frozen_columns BEFORE UPDATE ON "exports" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('status', 'failure_reason', 'counts', 'left_out', 'file_id', 'sha256', 'size_bytes', 'ready_at', 'expires_at');--> statement-breakpoint
CREATE TRIGGER exports_set_updated_at BEFORE UPDATE ON "exports" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
-- An export's file is read by its requester alone (policies.ts, fileReaders).
DROP POLICY "files_select" ON "files";--> statement-breakpoint
CREATE POLICY "files_select" ON "files" FOR SELECT USING (organization_id = (SELECT session_organization_id()) AND (created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT file_id FROM document_versions) OR id IN (SELECT file_id FROM renditions WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM audit_packages WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM audit_package_renewals WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM hold_exports WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM exports WHERE file_id IS NOT NULL AND created_by_actor_id = (SELECT app_actor_id()))));--> statement-breakpoint
-- The person each earlier event was done to (wave 7, SA-3), as the service now records it: the
-- member a role was granted or revoked from, invited, or removed; the outside participant; and
-- whoever started the case an owner decided past separation of duties.
UPDATE "audit_events" e SET affected_actor_id = m.actor_id FROM "members" m
 WHERE e.kind IN ('role.granted', 'role.revoked') AND m.id = (e.detail->>'member_id')::uuid AND m.organization_id = e.organization_id;--> statement-breakpoint
UPDATE "audit_events" e SET affected_actor_id = m.actor_id FROM "members" m
 WHERE e.kind IN ('member.invited', 'member.removed') AND m.id = e.subject_id AND m.organization_id = e.organization_id;--> statement-breakpoint
UPDATE "audit_events" e SET affected_actor_id = e.subject_id
 WHERE e.kind IN ('external_participant.invited', 'external_participant.disabled') AND e.subject_id IS NOT NULL;--> statement-breakpoint
UPDATE "audit_events" e SET affected_actor_id = c.created_by_actor_id FROM "cases" c
 WHERE e.kind = 'separation.bypassed' AND c.id = e.subject_id AND c.organization_id = e.organization_id;
