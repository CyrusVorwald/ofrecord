-- A capture marked degraded while audio arrives with nothing transcribed, and a segment left as a
-- gap marker for an attendee excluded from the transcript (wave 6; ADR 0018, section 6).
ALTER TABLE "meetings" ADD COLUMN "capture_degraded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD COLUMN "excluded_attendee_id" uuid;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_excluded_attendee_id_fk" FOREIGN KEY ("organization_id","excluded_attendee_id") REFERENCES "public"."meeting_attendees"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcript_segments" ADD CONSTRAINT "transcript_segments_excluded_check" CHECK ("transcript_segments"."excluded_attendee_id" is null or ("transcript_segments"."text" = '' and "transcript_segments"."speaker_label" is null and "transcript_segments"."speaker_actor_id" is null));--> statement-breakpoint
DROP TRIGGER meetings_frozen_columns ON "meetings";--> statement-breakpoint
REVOKE UPDATE ON "meetings" FROM ofrecord_app;--> statement-breakpoint
GRANT UPDATE (title, starts_at, ends_at, platform_meeting, platform_state, capture_state, capture_settings, capture_actor_id, capture_degraded_at, minutes_sent_at, archived_at) ON "meetings" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER meetings_frozen_columns BEFORE UPDATE ON "meetings" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('title', 'starts_at', 'ends_at', 'platform_meeting', 'platform_state', 'capture_state', 'capture_settings', 'capture_actor_id', 'capture_degraded_at', 'minutes_sent_at', 'archived_at');
