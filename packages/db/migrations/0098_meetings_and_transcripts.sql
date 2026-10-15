-- Meetings, their consent events, and transcript segments (wave 6; ADR 0018), the Organization's
-- meeting settings, and the change feed's meeting and transcript events read as their rows are.
CREATE TABLE "meeting_attendees" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"meeting_id" uuid NOT NULL,
	"actor_id" uuid,
	"name" text NOT NULL,
	"email" text,
	"platform_identity" text,
	"kind" text NOT NULL,
	"attended" boolean DEFAULT false NOT NULL,
	"joined_at" timestamp with time zone,
	"left_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "meeting_attendees_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "meeting_attendees_kind_check" CHECK ("meeting_attendees"."kind" in ('member', 'external_participant', 'outside')),
	CONSTRAINT "meeting_attendees_known_check" CHECK (("meeting_attendees"."kind" = 'outside') = ("meeting_attendees"."actor_id" is null)),
	CONSTRAINT "meeting_attendees_name_length_check" CHECK (length("meeting_attendees"."name") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "meeting_cases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"meeting_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"position" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "meeting_cases_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "meeting_cases_meeting_id_case_id_unique" UNIQUE("meeting_id","case_id")
);
--> statement-breakpoint
CREATE TABLE "meeting_consent_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"meeting_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"attendee_id" uuid,
	"actor_id" uuid NOT NULL,
	"rule_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"segment_id" uuid,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "meeting_consent_events_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "meeting_consent_events_kind_check" CHECK ("meeting_consent_events"."kind" in ('notice_sent', 'gate_answered', 'notice_spoken', 'notice_repeated', 'acknowledged', 'notified_by_announcement', 'paused', 'resumed', 'stopped', 'objected', 'speaker_excluded', 'redacted'))
);
--> statement-breakpoint
CREATE TABLE "meetings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"source" text NOT NULL,
	"platform_meeting" jsonb,
	"platform_state" text,
	"capture_state" text DEFAULT 'scheduled' NOT NULL,
	"capture_settings" jsonb,
	"capture_actor_id" uuid,
	"minutes_sent_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "meetings_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "meetings_source_check" CHECK ("meetings"."source" in ('ofrecord', 'teams', 'upload')),
	CONSTRAINT "meetings_platform_state_check" CHECK ("meetings"."platform_state" in ('waiting', 'fetched', 'blocked_by_policy', 'not_transcribed')),
	CONSTRAINT "meetings_capture_state_check" CHECK ("meetings"."capture_state" in ('scheduled', 'starting', 'capturing', 'paused', 'ended')),
	CONSTRAINT "meetings_title_length_check" CHECK (length("meetings"."title") between 1 and 200),
	CONSTRAINT "meetings_ends_check" CHECK ("meetings"."ends_at" is null or "meetings"."ends_at" >= "meetings"."starts_at"),
	CONSTRAINT "meetings_capture_check" CHECK ("meetings"."capture_state" = 'scheduled' or "meetings"."capture_actor_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "transcript_segments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"meeting_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"starts_ms" integer NOT NULL,
	"ends_ms" integer NOT NULL,
	"text" text NOT NULL,
	"channel" smallint,
	"speaker_label" text,
	"speaker_source" text NOT NULL,
	"speaker_actor_id" uuid,
	"adapter" text NOT NULL,
	"model_name" text NOT NULL,
	"model_version" text NOT NULL,
	"redacted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "transcript_segments_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "transcript_segments_meeting_id_sequence_unique" UNIQUE("meeting_id","sequence"),
	CONSTRAINT "transcript_segments_meeting_id_channel_starts_ms_unique" UNIQUE("meeting_id","channel","starts_ms"),
	CONSTRAINT "transcript_segments_speaker_source_check" CHECK ("transcript_segments"."speaker_source" in ('channel', 'platform', 'confirmed')),
	CONSTRAINT "transcript_segments_times_check" CHECK ("transcript_segments"."starts_ms" >= 0 and "transcript_segments"."ends_ms" >= "transcript_segments"."starts_ms"),
	CONSTRAINT "transcript_segments_text_length_check" CHECK (length("transcript_segments"."text") <= 10000),
	CONSTRAINT "transcript_segments_channel_check" CHECK ("transcript_segments"."channel" is null or "transcript_segments"."channel" in (0, 1))
);
--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "meeting_capture" text;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "meeting_ai" text;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "meeting_capture_rules" jsonb;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "meeting_notice_text" text;--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "meeting_acknowledgement" text;--> statement-breakpoint
ALTER TABLE "meeting_attendees" ADD CONSTRAINT "meeting_attendees_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_attendees" ADD CONSTRAINT "meeting_attendees_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_attendees" ADD CONSTRAINT "meeting_attendees_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_attendees" ADD CONSTRAINT "meeting_attendees_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_attendees" ADD CONSTRAINT "meeting_attendees_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_cases" ADD CONSTRAINT "meeting_cases_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_cases" ADD CONSTRAINT "meeting_cases_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_cases" ADD CONSTRAINT "meeting_cases_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_cases" ADD CONSTRAINT "meeting_cases_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_cases" ADD CONSTRAINT "meeting_cases_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_consent_events" ADD CONSTRAINT "meeting_consent_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_consent_events" ADD CONSTRAINT "meeting_consent_events_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_consent_events" ADD CONSTRAINT "meeting_consent_events_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_consent_events" ADD CONSTRAINT "meeting_consent_events_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_consent_events" ADD CONSTRAINT "meeting_consent_events_attendee_id_fk" FOREIGN KEY ("organization_id","attendee_id") REFERENCES "public"."meeting_attendees"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_consent_events" ADD CONSTRAINT "meeting_consent_events_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_capture_actor_id_fk" FOREIGN KEY ("organization_id","capture_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_speaker_actor_id_fk" FOREIGN KEY ("organization_id","speaker_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meeting_attendees_meeting_id_idx" ON "meeting_attendees" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX "meeting_cases_case_id_idx" ON "meeting_cases" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "meeting_consent_events_meeting_id_occurred_at_idx" ON "meeting_consent_events" USING btree ("meeting_id","occurred_at");--> statement-breakpoint
CREATE INDEX "meetings_project_id_starts_at_idx" ON "meetings" USING btree ("project_id","starts_at");--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_meeting_capture_check" CHECK ("organization_settings"."meeting_capture" in ('off', 'notes', 'transcript'));--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_meeting_ai_check" CHECK ("organization_settings"."meeting_ai" in ('off', 'on'));--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_meeting_acknowledgement_check" CHECK ("organization_settings"."meeting_acknowledgement" in ('announcement', 'members_click', 'all_explicit'));--> statement-breakpoint
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_meeting_notice_length_check" CHECK (length("organization_settings"."meeting_notice_text") <= 2000);--> statement-breakpoint
ALTER TABLE "meetings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "meetings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "meetings_select" ON "meetings" FOR SELECT USING (id NOT IN (SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id NOT IN (SELECT id FROM cases)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "meetings_insert" ON "meetings" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "meetings_update" ON "meetings" FOR UPDATE USING (id NOT IN (SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id NOT IN (SELECT id FROM cases)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "meetings" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "meetings" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (title, starts_at, ends_at, platform_meeting, platform_state, capture_state, capture_settings, capture_actor_id, minutes_sent_at, archived_at) ON "meetings" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER meetings_frozen_columns BEFORE UPDATE ON "meetings" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('title', 'starts_at', 'ends_at', 'platform_meeting', 'platform_state', 'capture_state', 'capture_settings', 'capture_actor_id', 'minutes_sent_at', 'archived_at');--> statement-breakpoint
CREATE TRIGGER meetings_set_updated_at BEFORE UPDATE ON "meetings" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "meeting_cases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "meeting_cases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "meeting_cases_select" ON "meeting_cases" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "meeting_cases_insert" ON "meeting_cases" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "meeting_cases" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "meeting_cases" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER meeting_cases_owner_scope BEFORE INSERT OR UPDATE ON "meeting_cases" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('meeting_id', 'meetings', 'meeting', 'case_id', 'cases', 'case');--> statement-breakpoint
ALTER TABLE "meeting_attendees" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "meeting_attendees" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "meeting_attendees_select" ON "meeting_attendees" FOR SELECT USING (meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "meeting_attendees_insert" ON "meeting_attendees" FOR INSERT WITH CHECK (meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "meeting_attendees_update" ON "meeting_attendees" FOR UPDATE USING (meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "meeting_attendees" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "meeting_attendees" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (attended, joined_at, left_at) ON "meeting_attendees" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER meeting_attendees_owner_scope BEFORE INSERT OR UPDATE ON "meeting_attendees" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('meeting_id', 'meetings', 'meeting');--> statement-breakpoint
CREATE TRIGGER meeting_attendees_frozen_columns BEFORE UPDATE ON "meeting_attendees" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('attended', 'joined_at', 'left_at');--> statement-breakpoint
CREATE TRIGGER meeting_attendees_set_updated_at BEFORE UPDATE ON "meeting_attendees" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "meeting_consent_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "meeting_consent_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "meeting_consent_events_select" ON "meeting_consent_events" FOR SELECT USING (meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "meeting_consent_events_insert" ON "meeting_consent_events" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "meeting_consent_events" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "meeting_consent_events" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER meeting_consent_events_owner_scope BEFORE INSERT OR UPDATE ON "meeting_consent_events" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('meeting_id', 'meetings', 'meeting');--> statement-breakpoint
ALTER TABLE "transcript_segments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "transcript_segments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "transcript_segments_select" ON "transcript_segments" FOR SELECT USING (meeting_id IN (SELECT meeting_id FROM meeting_attendees WHERE actor_id = (SELECT app_actor_id()) AND kind = 'member') AND meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "transcript_segments_insert" ON "transcript_segments" FOR INSERT WITH CHECK (meeting_id IN (SELECT id FROM meetings WHERE capture_actor_id = (SELECT app_actor_id())) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "transcript_segments" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "transcript_segments" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER transcript_segments_owner_scope BEFORE INSERT OR UPDATE ON "transcript_segments" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('meeting_id', 'meetings', 'meeting');--> statement-breakpoint
CREATE TRIGGER transcript_segments_frozen_columns BEFORE UPDATE ON "transcript_segments" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns();--> statement-breakpoint
REVOKE UPDATE ON "organization_settings" FROM ofrecord_app;--> statement-breakpoint
GRANT UPDATE (checks_ceiling, profile_ceiling_seen, calendar_time_zone, calendar_working_days, calendar_holidays, calendar_closed_days, reminder_first_after_days, reminder_every_days, reminder_warn_before_days, reminder_max, meeting_capture, meeting_ai, meeting_capture_rules, meeting_notice_text, meeting_acknowledgement) ON "organization_settings" TO ofrecord_app;--> statement-breakpoint
DROP POLICY "events_select" ON "events";--> statement-breakpoint
CREATE POLICY "events_select" ON "events" FOR SELECT USING (((created_by_actor_id = (SELECT app_actor_id()) AND type NOT IN ('notification.created', 'inbox_state.changed')) OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) OR (type NOT LIKE 'document.%' AND type NOT LIKE 'record.%' AND type NOT LIKE 'comment.%' AND type NOT LIKE 'view.%' AND type NOT LIKE 'draft.%' AND type NOT LIKE 'meeting.%' AND type NOT LIKE 'transcript.%' AND type NOT IN ('notification.created', 'inbox_state.changed')) OR (type LIKE 'document.%' AND subject_id IN (SELECT id FROM documents)) OR (type LIKE 'record.%' AND subject_id IN (SELECT id FROM records)) OR (type LIKE 'comment.%' AND subject_id IN (SELECT id FROM comments)) OR (type LIKE 'draft.%' AND subject_id IN (SELECT id FROM drafts)) OR (type LIKE 'meeting.%' AND subject_id IN (SELECT id FROM meetings)) OR (type LIKE 'transcript.%' AND subject_id IN (SELECT meeting_id FROM meeting_attendees WHERE actor_id = (SELECT app_actor_id()) AND kind = 'member') AND subject_id IN (SELECT id FROM meetings)) OR (type LIKE 'view.%' AND ((payload->>'shared')::boolean OR (payload->>'owner_actor_id')::uuid = (SELECT app_actor_id()))) OR (type IN ('notification.created', 'inbox_state.changed') AND (payload->>'actor_id')::uuid = (SELECT app_actor_id()))) AND (project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR ((created_by_actor_id = (SELECT app_actor_id()) AND type NOT IN ('notification.created', 'inbox_state.changed')) OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) OR (type NOT LIKE 'document.%' AND type NOT LIKE 'record.%' AND type NOT LIKE 'comment.%' AND type NOT LIKE 'view.%' AND type NOT LIKE 'draft.%' AND type NOT LIKE 'meeting.%' AND type NOT LIKE 'transcript.%' AND type NOT IN ('notification.created', 'inbox_state.changed')) OR (type LIKE 'document.%' AND subject_id IN (SELECT id FROM documents)) OR (type LIKE 'record.%' AND subject_id IN (SELECT id FROM records)) OR (type LIKE 'comment.%' AND subject_id IN (SELECT id FROM comments)) OR (type LIKE 'draft.%' AND subject_id IN (SELECT id FROM drafts)) OR (type LIKE 'meeting.%' AND subject_id IN (SELECT id FROM meetings)) OR (type LIKE 'transcript.%' AND subject_id IN (SELECT meeting_id FROM meeting_attendees WHERE actor_id = (SELECT app_actor_id()) AND kind = 'member') AND subject_id IN (SELECT id FROM meetings)) OR (type LIKE 'view.%' AND ((payload->>'shared')::boolean OR (payload->>'owner_actor_id')::uuid = (SELECT app_actor_id()))) OR (type IN ('notification.created', 'inbox_state.changed') AND (payload->>'actor_id')::uuid = (SELECT app_actor_id()))) AND (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) OR ((created_by_actor_id = (SELECT app_actor_id()) AND type NOT IN ('notification.created', 'inbox_state.changed')) OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) OR (type NOT LIKE 'document.%' AND type NOT LIKE 'record.%' AND type NOT LIKE 'comment.%' AND type NOT LIKE 'view.%' AND type NOT LIKE 'draft.%' AND type NOT LIKE 'meeting.%' AND type NOT LIKE 'transcript.%' AND type NOT IN ('notification.created', 'inbox_state.changed')) OR (type LIKE 'document.%' AND subject_id IN (SELECT id FROM documents)) OR (type LIKE 'record.%' AND subject_id IN (SELECT id FROM records)) OR (type LIKE 'comment.%' AND subject_id IN (SELECT id FROM comments)) OR (type LIKE 'draft.%' AND subject_id IN (SELECT id FROM drafts)) OR (type LIKE 'meeting.%' AND subject_id IN (SELECT id FROM meetings)) OR (type LIKE 'transcript.%' AND subject_id IN (SELECT meeting_id FROM meeting_attendees WHERE actor_id = (SELECT app_actor_id()) AND kind = 'member') AND subject_id IN (SELECT id FROM meetings)) OR (type LIKE 'view.%' AND ((payload->>'shared')::boolean OR (payload->>'owner_actor_id')::uuid = (SELECT app_actor_id()))) OR (type IN ('notification.created', 'inbox_state.changed') AND (payload->>'actor_id')::uuid = (SELECT app_actor_id()))) AND ((case_id IS NULL AND (type NOT LIKE 'audit\_package.%' OR subject_id IN (SELECT id FROM audit_packages))) OR case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) OR (SELECT app_is_worker()));
