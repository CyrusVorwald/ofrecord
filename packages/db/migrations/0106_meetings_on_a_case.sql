-- Meetings on a Case (wave 6, slice C; ADR 0018): Your notes, a platform's own AI summary kept apart,
-- a person's read-only calendar, Graph subscriptions for Teams transcripts, the invitation's notice,
-- the calendar and Teams tenant settings, and a transcript written by its uploader or by the System's
-- Graph fetch.
CREATE TABLE "calendar_connections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"account" text NOT NULL,
	"token_sealed" text,
	"scopes" text[] NOT NULL,
	"state_nonce" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "calendar_connections_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "calendar_connections_state_nonce_unique" UNIQUE("state_nonce"),
	CONSTRAINT "calendar_connections_provider_check" CHECK ("calendar_connections"."provider" in ('microsoft', 'google')),
	CONSTRAINT "calendar_connections_owner_check" CHECK ("calendar_connections"."actor_id" = "calendar_connections"."created_by_actor_id"),
	CONSTRAINT "calendar_connections_token_check" CHECK (("calendar_connections"."revoked_at" is null) = ("calendar_connections"."token_sealed" is not null)),
	CONSTRAINT "calendar_connections_account_length_check" CHECK (length("calendar_connections"."account") between 1 and 320)
);
--> statement-breakpoint
CREATE TABLE "personal_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"meeting_id" uuid NOT NULL,
	"owner_actor_id" uuid NOT NULL,
	"content" jsonb NOT NULL,
	"client_at" timestamp with time zone NOT NULL,
	"added_document_version_id" uuid,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "personal_notes_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "personal_notes_meeting_id_owner_actor_id_unique" UNIQUE("meeting_id","owner_actor_id"),
	CONSTRAINT "personal_notes_owner_check" CHECK ("personal_notes"."owner_actor_id" = "personal_notes"."created_by_actor_id"),
	CONSTRAINT "personal_notes_size_check" CHECK (length("personal_notes"."content"::text) <= 500000)
);
--> statement-breakpoint
CREATE TABLE "platform_subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"meeting_id" uuid NOT NULL,
	"subscription_id" text NOT NULL,
	"resource" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"renewed_at" timestamp with time zone,
	"client_state_hash" text NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "platform_subscriptions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "platform_subscriptions_platform_subscription_id_unique" UNIQUE("platform","subscription_id"),
	CONSTRAINT "platform_subscriptions_platform_check" CHECK ("platform_subscriptions"."platform" in ('teams'))
);
--> statement-breakpoint
CREATE TABLE "platform_summaries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"meeting_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"product" text NOT NULL,
	"source_id" text NOT NULL,
	"content" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "platform_summaries_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "platform_summaries_meeting_id_source_id_content_hash_unique" UNIQUE("meeting_id","source_id","content_hash"),
	CONSTRAINT "platform_summaries_platform_check" CHECK ("platform_summaries"."platform" in ('teams'))
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_check";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_check";--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "calendar_reading" boolean;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "teams_tenant_id" text;--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD CONSTRAINT "calendar_connections_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD CONSTRAINT "calendar_connections_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_connections" ADD CONSTRAINT "calendar_connections_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_notes" ADD CONSTRAINT "personal_notes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_notes" ADD CONSTRAINT "personal_notes_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_notes" ADD CONSTRAINT "personal_notes_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_notes" ADD CONSTRAINT "personal_notes_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_notes" ADD CONSTRAINT "personal_notes_owner_actor_id_fk" FOREIGN KEY ("organization_id","owner_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_subscriptions" ADD CONSTRAINT "platform_subscriptions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_subscriptions" ADD CONSTRAINT "platform_subscriptions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_subscriptions" ADD CONSTRAINT "platform_subscriptions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_subscriptions" ADD CONSTRAINT "platform_subscriptions_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_summaries" ADD CONSTRAINT "platform_summaries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_summaries" ADD CONSTRAINT "platform_summaries_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_summaries" ADD CONSTRAINT "platform_summaries_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_summaries" ADD CONSTRAINT "platform_summaries_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_connections_live_unique" ON "calendar_connections" USING btree ("organization_id","actor_id","provider") WHERE "calendar_connections"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "platform_subscriptions_meeting_id_idx" ON "platform_subscriptions" USING btree ("meeting_id");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_check" CHECK ("notifications"."kind" in ('assigned', 'reassigned', 'returned', 'overdue', 'resent', 'job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'reminder', 'due_soon', 'meeting_invited', 'view_matched'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_check" CHECK (("notifications"."kind" in ('job_failed', 'invited', 'mentioned', 'replied', 'checks_ceiling_raised', 'digest', 'decided', 'commented', 'view_matched', 'meeting_invited')) = ("notifications"."assignment_id" is null));--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_teams_tenant_check" CHECK ("organization_settings"."teams_tenant_id" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');--> statement-breakpoint
ALTER TABLE "personal_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "personal_notes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "personal_notes_select" ON "personal_notes" FOR SELECT USING (owner_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "personal_notes_insert" ON "personal_notes" FOR INSERT WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "personal_notes_update" ON "personal_notes" FOR UPDATE USING (owner_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
REVOKE UPDATE ON "personal_notes" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "personal_notes" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (content, client_at, added_document_version_id, deleted_at) ON "personal_notes" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER personal_notes_owner_scope BEFORE INSERT OR UPDATE ON "personal_notes" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('meeting_id', 'meetings', 'meeting');--> statement-breakpoint
CREATE TRIGGER personal_notes_frozen_columns BEFORE UPDATE ON "personal_notes" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('content', 'client_at', 'added_document_version_id', 'deleted_at');--> statement-breakpoint
CREATE TRIGGER personal_notes_set_updated_at BEFORE UPDATE ON "personal_notes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "platform_summaries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "platform_summaries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "platform_summaries_select" ON "platform_summaries" FOR SELECT USING ((meeting_id IN (SELECT meeting_id FROM meeting_attendees WHERE actor_id = (SELECT app_actor_id()) AND kind = 'member') OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())) AND meeting_id IN (SELECT id FROM meetings WHERE source = 'teams'))) AND meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "platform_summaries_insert" ON "platform_summaries" FOR INSERT WITH CHECK ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())) AND meeting_id IN (SELECT id FROM meetings WHERE source = 'teams') AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "platform_summaries" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "platform_summaries" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER platform_summaries_owner_scope BEFORE INSERT OR UPDATE ON "platform_summaries" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('meeting_id', 'meetings', 'meeting');--> statement-breakpoint
ALTER TABLE "calendar_connections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "calendar_connections" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "calendar_connections_select" ON "calendar_connections" FOR SELECT USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "calendar_connections_insert" ON "calendar_connections" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "calendar_connections_update" ON "calendar_connections" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "calendar_connections" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "calendar_connections" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (account, token_sealed, scopes, revoked_at) ON "calendar_connections" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER calendar_connections_set_updated_at BEFORE UPDATE ON "calendar_connections" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "platform_subscriptions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "platform_subscriptions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "platform_subscriptions_select" ON "platform_subscriptions" FOR SELECT USING ((((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT holds_organization_permission('org.manage')) AND organization_id = (SELECT session_organization_id()))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "platform_subscriptions_insert" ON "platform_subscriptions" FOR INSERT WITH CHECK (((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) AND meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "platform_subscriptions_update" ON "platform_subscriptions" FOR UPDATE USING ((((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT holds_organization_permission('org.manage')) AND organization_id = (SELECT session_organization_id()))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK ((((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT holds_organization_permission('org.manage')) AND organization_id = (SELECT session_organization_id()))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
REVOKE UPDATE ON "platform_subscriptions" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "platform_subscriptions" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (expires_at, renewed_at, ended_at) ON "platform_subscriptions" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER platform_subscriptions_owner_scope BEFORE INSERT OR UPDATE ON "platform_subscriptions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('meeting_id', 'meetings', 'meeting');--> statement-breakpoint
CREATE TRIGGER platform_subscriptions_frozen_columns BEFORE UPDATE ON "platform_subscriptions" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('expires_at', 'renewed_at', 'ended_at');--> statement-breakpoint
CREATE TRIGGER platform_subscriptions_set_updated_at BEFORE UPDATE ON "platform_subscriptions" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
DROP POLICY "transcript_segments_select" ON "transcript_segments";--> statement-breakpoint
DROP POLICY "transcript_segments_insert" ON "transcript_segments";--> statement-breakpoint
CREATE POLICY "transcript_segments_select" ON "transcript_segments" FOR SELECT USING ((meeting_id IN (SELECT meeting_id FROM meeting_attendees WHERE actor_id = (SELECT app_actor_id()) AND kind = 'member') OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())) AND meeting_id IN (SELECT id FROM meetings WHERE source = 'teams'))) AND meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "transcript_segments_insert" ON "transcript_segments" FOR INSERT WITH CHECK ((meeting_id IN (SELECT id FROM meetings WHERE capture_actor_id = (SELECT app_actor_id())) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())) AND meeting_id IN (SELECT id FROM meetings WHERE source = 'teams'))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
REVOKE UPDATE ON "organization_settings" FROM ofrecord_app;--> statement-breakpoint
GRANT UPDATE (checks_ceiling, profile_ceiling_seen, calendar_time_zone, calendar_working_days, calendar_holidays, calendar_closed_days, reminder_first_after_days, reminder_every_days, reminder_warn_before_days, reminder_max, meeting_capture, meeting_ai, meeting_capture_rules, meeting_notice_text, meeting_acknowledgement, assistant_enabled, calendar_reading, teams_tenant_id) ON "organization_settings" TO ofrecord_app;
--> statement-breakpoint
DROP TRIGGER meetings_frozen_columns ON "meetings";--> statement-breakpoint
REVOKE UPDATE ON "meetings" FROM ofrecord_app;--> statement-breakpoint
GRANT UPDATE (title, source, starts_at, ends_at, platform_meeting, platform_state, capture_state, capture_settings, capture_actor_id, capture_degraded_at, minutes_sent_at, archived_at) ON "meetings" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER meetings_frozen_columns BEFORE UPDATE ON "meetings" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('title', 'source', 'starts_at', 'ends_at', 'platform_meeting', 'platform_state', 'capture_state', 'capture_settings', 'capture_actor_id', 'capture_degraded_at', 'minutes_sent_at', 'archived_at');
