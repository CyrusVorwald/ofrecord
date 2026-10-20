-- Retention and legal holds (wave 6, slice F; ADR 0018, section 8; docs/security.md, Retention).
-- One hold check, `hold_ids_covering`, which every deletion path calls: the disposal and redaction
-- functions, the triggers that refuse a person's delete of notes, skip a held unsent text in the
-- purge, and keep earlier words a writer or an app changes, and the export under a hold. Each of
-- these functions runs as the owner and turns `app.records_function` on while it runs
-- (`records_enter`), setting it back as it was before it returns (`records_leave`); only then is
-- `app_records_function()` true, and row security lets it read what it must judge, across the
-- acting session's own reach, while it filters by Organization itself. `ofrecord_app` is never the
-- owner, so the variable set any other way opens nothing.
CREATE FUNCTION app_records_function() RETURNS boolean
  LANGUAGE plpgsql STABLE PARALLEL SAFE SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN current_user <> 'ofrecord_app' AND COALESCE(current_setting('app.records_function', true), '') = 'on'; END $fn$;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_records_function() TO ofrecord_app;--> statement-breakpoint
CREATE FUNCTION records_enter() RETURNS text
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public
  AS $fn$
DECLARE
  prev text := COALESCE(current_setting('app.records_function', true), '');
BEGIN
  PERFORM set_config('app.records_function', 'on', true);
  RETURN prev;
END
$fn$;--> statement-breakpoint
CREATE FUNCTION records_leave(prev text) RETURNS void
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public
  AS $fn$ BEGIN PERFORM set_config('app.records_function', prev, true); END $fn$;--> statement-breakpoint
CREATE TABLE "disposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"subject_kind" text NOT NULL,
	"meeting_id" uuid NOT NULL,
	"retention_class" text NOT NULL,
	"citation" text NOT NULL,
	"count" integer NOT NULL,
	"subject_ids" uuid[] NOT NULL,
	"hashes" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "disposals_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "disposals_subject_kind_check" CHECK ("disposals"."subject_kind" in ('transcript_segments', 'personal_notes')),
	CONSTRAINT "disposals_retention_class_check" CHECK ("disposals"."retention_class" in ('case_file', 'intermediary_transcript', 'personal_notes', 'brief', 'page_revision', 'context_item', 'lead')),
	CONSTRAINT "disposals_citation_length_check" CHECK (length("disposals"."citation") between 1 and 200),
	CONSTRAINT "disposals_count_check" CHECK ("disposals"."count" = cardinality("disposals"."subject_ids") and "disposals"."count" = cardinality("disposals"."hashes") and "disposals"."count" > 0)
);
--> statement-breakpoint
CREATE TABLE "held_copies" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"legal_hold_ids" uuid[] NOT NULL,
	"content" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "held_copies_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "held_copies_subject_kind_check" CHECK ("held_copies"."subject_kind" in ('transcript_segment', 'personal_notes', 'unsent_text', 'context_item', 'page_revision', 'held_copy')),
	CONSTRAINT "held_copies_holds_check" CHECK (cardinality("held_copies"."legal_hold_ids") > 0)
);
--> statement-breakpoint
CREATE TABLE "hold_exports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"legal_hold_id" uuid NOT NULL,
	"items" jsonb NOT NULL,
	"counts" jsonb NOT NULL,
	"file_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "hold_exports_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "hold_exports_items_check" CHECK (jsonb_typeof("hold_exports"."items") = 'array')
);
--> statement-breakpoint
CREATE TABLE "legal_holds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"case_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"meeting_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"custodian_actor_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"whole_organization" boolean DEFAULT false NOT NULL,
	"starts_on" date,
	"ends_on" date,
	"released_at" timestamp with time zone,
	"released_by_actor_id" uuid,
	"protection_ended_at" timestamp with time zone,
	"protection_ended_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "legal_holds_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "legal_holds_kind_check" CHECK ("legal_holds"."kind" in ('litigation', 'records_request')),
	CONSTRAINT "legal_holds_name_length_check" CHECK (length("legal_holds"."name") between 1 and 200),
	CONSTRAINT "legal_holds_reason_length_check" CHECK (length("legal_holds"."reason") between 1 and 2000),
	CONSTRAINT "legal_holds_scope_check" CHECK (case when "legal_holds"."whole_organization" then cardinality("legal_holds"."case_ids") + cardinality("legal_holds"."meeting_ids") + cardinality("legal_holds"."custodian_actor_ids") = 0 else cardinality("legal_holds"."case_ids") + cardinality("legal_holds"."meeting_ids") + cardinality("legal_holds"."custodian_actor_ids") between 1 and 300 end),
	CONSTRAINT "legal_holds_dates_check" CHECK ("legal_holds"."starts_on" is null or "legal_holds"."ends_on" is null or "legal_holds"."ends_on" >= "legal_holds"."starts_on"),
	CONSTRAINT "legal_holds_released_check" CHECK (("legal_holds"."released_at" is null) = ("legal_holds"."released_by_actor_id" is null)),
	CONSTRAINT "legal_holds_protection_ended_check" CHECK (("legal_holds"."protection_ended_at" is null) = ("legal_holds"."protection_ended_by_actor_id" is null) and ("legal_holds"."protection_ended_at" is null or "legal_holds"."released_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "organization_settings" ADD COLUMN "government_entity" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "disposals" ADD CONSTRAINT "disposals_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "disposals" ADD CONSTRAINT "disposals_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "disposals" ADD CONSTRAINT "disposals_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_copies" ADD CONSTRAINT "held_copies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_copies" ADD CONSTRAINT "held_copies_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hold_exports" ADD CONSTRAINT "hold_exports_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hold_exports" ADD CONSTRAINT "hold_exports_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hold_exports" ADD CONSTRAINT "hold_exports_legal_hold_id_fk" FOREIGN KEY ("organization_id","legal_hold_id") REFERENCES "public"."legal_holds"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hold_exports" ADD CONSTRAINT "hold_exports_file_id_fk" FOREIGN KEY ("organization_id","file_id") REFERENCES "public"."files"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_released_by_actor_id_fk" FOREIGN KEY ("organization_id","released_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_protection_ended_by_actor_id_fk" FOREIGN KEY ("organization_id","protection_ended_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "disposals_meeting_id_idx" ON "disposals" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX "held_copies_subject_kind_subject_id_idx" ON "held_copies" USING btree ("subject_kind","subject_id");--> statement-breakpoint
CREATE INDEX "hold_exports_legal_hold_id_idx" ON "hold_exports" USING btree ("legal_hold_id");--> statement-breakpoint
ALTER TABLE "legal_holds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "legal_holds" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "legal_holds_select" ON "legal_holds" FOR SELECT USING ((SELECT holds_organization_permission('org.records.manage')) AND (organization_id = (SELECT session_organization_id())) OR (SELECT app_records_function()));--> statement-breakpoint
CREATE POLICY "legal_holds_insert" ON "legal_holds" FOR INSERT WITH CHECK ((SELECT holds_organization_permission('org.records.manage')) AND created_by_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "legal_holds_update" ON "legal_holds" FOR UPDATE USING ((SELECT holds_organization_permission('org.records.manage')) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((SELECT holds_organization_permission('org.records.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "legal_holds" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "legal_holds" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (released_at, released_by_actor_id, protection_ended_at, protection_ended_by_actor_id) ON "legal_holds" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER legal_holds_frozen_columns BEFORE UPDATE ON "legal_holds" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('released_at', 'released_by_actor_id', 'protection_ended_at', 'protection_ended_by_actor_id');--> statement-breakpoint
CREATE TRIGGER legal_holds_set_updated_at BEFORE UPDATE ON "legal_holds" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "hold_exports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "hold_exports" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "hold_exports_select" ON "hold_exports" FOR SELECT USING (((SELECT holds_organization_permission('org.records.manage')) OR (SELECT holds_organization_permission('org.audit.read'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "hold_exports_insert" ON "hold_exports" FOR INSERT WITH CHECK ((SELECT app_records_function()));--> statement-breakpoint
CREATE POLICY "hold_exports_update" ON "hold_exports" FOR UPDATE USING (file_id IS NULL AND (SELECT holds_organization_permission('org.records.manage')) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((SELECT holds_organization_permission('org.records.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "hold_exports" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "hold_exports" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (file_id) ON "hold_exports" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER hold_exports_frozen_columns BEFORE UPDATE ON "hold_exports" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('file_id');--> statement-breakpoint
ALTER TABLE "disposals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "disposals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "disposals_select" ON "disposals" FOR SELECT USING (((SELECT holds_organization_permission('org.records.manage')) OR (SELECT holds_organization_permission('org.audit.read'))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "disposals_insert" ON "disposals" FOR INSERT WITH CHECK ((SELECT app_records_function()));--> statement-breakpoint
GRANT SELECT, INSERT ON "disposals" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "disposals" FROM ofrecord_app;--> statement-breakpoint
ALTER TABLE "held_copies" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "held_copies" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "held_copies_select" ON "held_copies" FOR SELECT USING ((SELECT app_records_function()));--> statement-breakpoint
CREATE POLICY "held_copies_insert" ON "held_copies" FOR INSERT WITH CHECK ((SELECT app_records_function()));--> statement-breakpoint
GRANT SELECT, INSERT ON "held_copies" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "held_copies" FROM ofrecord_app;--> statement-breakpoint
DROP POLICY "files_select" ON "files";--> statement-breakpoint
CREATE POLICY "files_select" ON "files" FOR SELECT USING (organization_id = (SELECT session_organization_id()) AND (created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT file_id FROM document_versions) OR id IN (SELECT file_id FROM renditions WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM audit_packages WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM audit_package_renewals WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM hold_exports WHERE file_id IS NOT NULL)));--> statement-breakpoint
DROP POLICY "organization_settings_select" ON "organization_settings";--> statement-breakpoint
CREATE POLICY "organization_settings_select" ON "organization_settings" FOR SELECT USING (organization_id = ANY((SELECT visible_organization_ids())::uuid[]) OR (SELECT app_is_worker()) OR (SELECT app_records_function()));--> statement-breakpoint
DROP POLICY "meetings_select" ON "meetings";--> statement-breakpoint
CREATE POLICY "meetings_select" ON "meetings" FOR SELECT USING (id NOT IN (SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id NOT IN (SELECT id FROM cases)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) OR (SELECT app_records_function()));--> statement-breakpoint
DROP POLICY "meeting_cases_select" ON "meeting_cases";--> statement-breakpoint
CREATE POLICY "meeting_cases_select" ON "meeting_cases" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]) OR (SELECT app_records_function()));--> statement-breakpoint
DROP POLICY "meeting_attendees_select" ON "meeting_attendees";--> statement-breakpoint
CREATE POLICY "meeting_attendees_select" ON "meeting_attendees" FOR SELECT USING (meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) OR (SELECT app_records_function()));--> statement-breakpoint
DROP POLICY "transcript_segments_select" ON "transcript_segments";--> statement-breakpoint
CREATE POLICY "transcript_segments_select" ON "transcript_segments" FOR SELECT USING ((meeting_id IN (SELECT meeting_id FROM meeting_attendees WHERE actor_id = (SELECT app_actor_id()) AND kind = 'member') OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())) AND meeting_id IN (SELECT id FROM meetings WHERE source = 'teams'))) AND meeting_id IN (SELECT id FROM meetings) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) OR (SELECT app_records_function()));--> statement-breakpoint
DROP POLICY "personal_notes_select" ON "personal_notes";--> statement-breakpoint
CREATE POLICY "personal_notes_select" ON "personal_notes" FOR SELECT USING (owner_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) OR (SELECT app_records_function()));--> statement-breakpoint
DROP POLICY "unsent_texts_select" ON "unsent_texts";--> statement-breakpoint
CREATE POLICY "unsent_texts_select" ON "unsent_texts" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_is_worker()) AND updated_at < now() - interval '30 days') OR (SELECT app_records_function()));--> statement-breakpoint
DROP POLICY "context_items_select" ON "context_items";--> statement-breakpoint
CREATE POLICY "context_items_select" ON "context_items" FOR SELECT USING ((created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT cl.context_item_id FROM context_links cl WHERE cl.unlinked_at IS NULL AND cl.case_id IN (SELECT id FROM cases))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) OR (SELECT app_records_function()));--> statement-breakpoint
DROP POLICY "context_links_select" ON "context_links";--> statement-breakpoint
CREATE POLICY "context_links_select" ON "context_links" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]) OR (SELECT app_records_function()));--> statement-breakpoint
DROP POLICY "pages_select" ON "pages";--> statement-breakpoint
CREATE POLICY "pages_select" ON "pages" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (SELECT app_records_function()));--> statement-breakpoint
DROP POLICY "page_revisions_select" ON "page_revisions";--> statement-breakpoint
CREATE POLICY "page_revisions_select" ON "page_revisions" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (SELECT app_records_function()));--> statement-breakpoint
DROP POLICY "text_references_select" ON "text_references";--> statement-breakpoint
CREATE POLICY "text_references_select" ON "text_references" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[]) OR record_id IN (SELECT id FROM records)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (SELECT app_records_function()));--> statement-breakpoint
CREATE POLICY "transcript_segments_update" ON "transcript_segments" FOR UPDATE USING ((SELECT app_records_function())) WITH CHECK ((SELECT app_records_function()));--> statement-breakpoint
CREATE POLICY "transcript_segments_delete" ON "transcript_segments" FOR DELETE USING ((SELECT app_records_function()));--> statement-breakpoint
CREATE POLICY "personal_notes_delete" ON "personal_notes" FOR DELETE USING ((SELECT app_records_function()));--> statement-breakpoint
DROP TRIGGER transcript_segments_frozen_columns ON "transcript_segments";--> statement-breakpoint
CREATE TRIGGER transcript_segments_frozen_columns BEFORE UPDATE ON "transcript_segments" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('text', 'redacted_at');--> statement-breakpoint
-- What a piece of material is about, by kind: its Organization, its Cases, its Meetings, its
-- people (custodians it belongs to), and its time. A Meeting's people are its attendees, the person
-- who captured it, and who added it; a note's, its writer alone.
CREATE FUNCTION material_facets(p_kind text, p_id uuid,
    OUT organization_id uuid, OUT case_ids uuid[], OUT meeting_ids uuid[], OUT people uuid[], OUT at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $fn$
DECLARE
  m uuid;
  prev text := records_enter();
BEGIN
  case_ids := '{}'; meeting_ids := '{}'; people := '{}';
  <<body>>
  BEGIN
  IF p_kind IN ('meeting', 'transcript_segment', 'personal_notes') THEN
    IF p_kind = 'transcript_segment' THEN
      SELECT s.meeting_id INTO m FROM transcript_segments s WHERE s.id = p_id;
    ELSIF p_kind = 'personal_notes' THEN
      SELECT n.meeting_id, ARRAY[n.owner_actor_id] INTO m, people FROM personal_notes n WHERE n.id = p_id;
    ELSE
      m := p_id;
    END IF;
    SELECT mt.organization_id, mt.starts_at INTO organization_id, at FROM meetings mt WHERE mt.id = m;
    IF organization_id IS NULL THEN EXIT body; END IF;
    meeting_ids := ARRAY[m];
    case_ids := ARRAY(SELECT mc.case_id FROM meeting_cases mc WHERE mc.meeting_id = m);
    IF p_kind <> 'personal_notes' THEN
      people := ARRAY(
        SELECT a.actor_id FROM meeting_attendees a WHERE a.meeting_id = m AND a.actor_id IS NOT NULL
        UNION SELECT mt.capture_actor_id FROM meetings mt WHERE mt.id = m AND mt.capture_actor_id IS NOT NULL
        UNION SELECT mt.created_by_actor_id FROM meetings mt WHERE mt.id = m);
    END IF;
  ELSIF p_kind = 'unsent_text' THEN
    SELECT u.organization_id, CASE WHEN u.case_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[u.case_id] END,
           ARRAY[u.actor_id], u.updated_at
      INTO organization_id, case_ids, people, at
      FROM unsent_texts u WHERE u.id = p_id;
  ELSIF p_kind = 'context_item' THEN
    SELECT ci.organization_id, ci.occurred_at INTO organization_id, at FROM context_items ci WHERE ci.id = p_id;
    case_ids := ARRAY(SELECT DISTINCT cl.case_id FROM context_links cl WHERE cl.context_item_id = p_id);
    people := ARRAY(
      SELECT x FROM (
        SELECT ci.author_actor_id AS x FROM context_items ci WHERE ci.id = p_id
        UNION SELECT ci.created_by_actor_id FROM context_items ci WHERE ci.id = p_id
        UNION SELECT cl.linked_by_actor_id FROM context_links cl WHERE cl.context_item_id = p_id) q
      WHERE x IS NOT NULL);
  ELSIF p_kind = 'page_revision' THEN
    SELECT p.organization_id, ARRAY[p.case_id],
           CASE WHEN p.meeting_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[p.meeting_id] END,
           ARRAY[r.created_by_actor_id], r.created_at
      INTO organization_id, case_ids, meeting_ids, people, at
      FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE r.id = p_id;
  ELSE
    RAISE EXCEPTION 'There is no material of the kind %.', p_kind USING ERRCODE = 'invalid_parameter_value';
  END IF;
  END body;
  PERFORM records_leave(prev);
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION material_facets(text, uuid) FROM PUBLIC;--> statement-breakpoint
-- The one hold check: the holds of the material's Organization that protect it now (in force, or
-- released under 30 days ago unless a records officer ended that early) and whose scope meets it:
-- the whole Organization, or one of its Cases, its Meeting, or one of its people; and its day, in
-- the Organization's time zone, within the hold's dates when it has them.
CREATE FUNCTION hold_ids_covering(p_kind text, p_id uuid) RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $fn$
DECLARE
  f record;
  zone text;
  day date;
  found uuid[] := '{}';
  prev text;
BEGIN
  SELECT * INTO f FROM material_facets(p_kind, p_id);
  IF f.organization_id IS NULL THEN RETURN found; END IF;
  prev := records_enter();
  SELECT s.calendar_time_zone INTO zone FROM organization_settings s WHERE s.organization_id = f.organization_id;
  day := (f.at AT TIME ZONE COALESCE(zone, 'UTC'))::date;
  found := ARRAY(
    SELECT h.id FROM legal_holds h
     WHERE h.organization_id = f.organization_id
       AND (h.released_at IS NULL OR (h.released_at > now() - interval '30 days' AND h.protection_ended_at IS NULL))
       AND (h.whole_organization OR h.case_ids && f.case_ids OR h.meeting_ids && f.meeting_ids
            OR h.custodian_actor_ids && f.people)
       AND (h.starts_on IS NULL OR day >= h.starts_on)
       AND (h.ends_on IS NULL OR day <= h.ends_on)
     ORDER BY h.id);
  PERFORM records_leave(prev);
  RETURN found;
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION hold_ids_covering(text, uuid) FROM PUBLIC;--> statement-breakpoint
-- Whether a hold covers the material: what the service asks to refuse in the product's words.
CREATE FUNCTION material_held(p_kind text, p_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN cardinality(hold_ids_covering(p_kind, p_id)) > 0; END $fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION material_held(text, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION material_held(text, uuid) TO ofrecord_app;--> statement-breakpoint
-- A new UUIDv7, as the service makes them.
CREATE FUNCTION records_uuid() RETURNS uuid
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3) FROM 1 FOR 6), 52, 1), 53, 1), 'hex')::uuid; END $fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION records_uuid() FROM PUBLIC;--> statement-breakpoint
CREATE FUNCTION records_sha256(content text) RETURNS text
  LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN encode(sha256(convert_to(content, 'UTF8')), 'hex'); END $fn$;--> statement-breakpoint
-- The words of an editor's document, every `text` in it, so a note's length is its words', not its markup's.
CREATE FUNCTION records_words(doc jsonb) RETURNS text
  LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN COALESCE((SELECT string_agg(t #>> '{}', ' ') FROM jsonb_path_query(doc, 'strict $.**.text') t), ''); END $fn$;--> statement-breakpoint
-- Keeps earlier words a hold covers before they change: always for an item an app refreshed, and
-- for words a person types once a sitting (the earlier save over ten minutes old) or when the new
-- words are under half as long, so an autosave each second keeps no copy per keystroke and a
-- deletion within a sitting is still kept. Read by no one but the export.
CREATE FUNCTION keep_held_copy(p_kind text, p_id uuid, p_organization_id uuid, p_content jsonb,
    p_changed_at timestamptz, p_old_length int, p_new_length int, p_always boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $fn$
DECLARE
  covering uuid[] := hold_ids_covering(p_kind, p_id);
  prev text;
BEGIN
  IF cardinality(covering) = 0 THEN RETURN; END IF;
  IF NOT p_always AND p_changed_at > now() - interval '10 minutes' AND p_new_length * 2 >= p_old_length THEN
    RETURN;
  END IF;
  prev := records_enter();
  INSERT INTO held_copies (id, organization_id, subject_kind, subject_id, legal_hold_ids, content, content_hash, created_by_actor_id)
  VALUES (records_uuid(), p_organization_id, p_kind, p_id, covering, p_content, records_sha256(p_content::text),
          COALESCE(app_actor_id(), (SELECT o.system_actor_id FROM organizations o WHERE o.id = p_organization_id)));
  PERFORM records_leave(prev);
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION keep_held_copy(text, uuid, uuid, jsonb, timestamptz, int, int, boolean) FROM PUBLIC;--> statement-breakpoint
-- Your notes: a delete under a hold is refused (spoliation), and changed words are kept unread.
CREATE FUNCTION personal_notes_hold_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $fn$
BEGIN
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN PERFORM records_lock(OLD.organization_id); END IF;
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL AND material_held('personal_notes', OLD.id) THEN
    RAISE EXCEPTION 'A legal hold covers these notes, so they cannot be deleted.' USING ERRCODE = 'OFRHD';
  END IF;
  IF NEW.content IS DISTINCT FROM OLD.content THEN
    PERFORM keep_held_copy('personal_notes', OLD.id, OLD.organization_id, OLD.content, OLD.updated_at,
      length(records_words(OLD.content)), length(records_words(NEW.content)), false);
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION personal_notes_hold_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER personal_notes_hold_guard BEFORE UPDATE ON "personal_notes" FOR EACH ROW EXECUTE FUNCTION personal_notes_hold_guard();--> statement-breakpoint
-- Unsent words: the 30-day purge passes over a held row (the row is skipped, so one held row never
-- stops the maintenance run), and words cleared or changed under a hold are kept unread.
CREATE FUNCTION unsent_texts_hold_delete() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $fn$
BEGIN
  IF material_held('unsent_text', OLD.id) THEN RETURN NULL; END IF;
  RETURN OLD;
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION unsent_texts_hold_delete() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER unsent_texts_hold_delete BEFORE DELETE ON "unsent_texts" FOR EACH ROW EXECUTE FUNCTION unsent_texts_hold_delete();--> statement-breakpoint
CREATE FUNCTION unsent_texts_hold_update() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $fn$
BEGIN
  IF NEW.body IS DISTINCT FROM OLD.body AND OLD.body <> '' THEN
    PERFORM keep_held_copy('unsent_text', OLD.id, OLD.organization_id,
      jsonb_build_object('place', OLD.place, 'case_id', OLD.case_id, 'record_id', OLD.record_id, 'body', OLD.body),
      OLD.updated_at, length(OLD.body), length(NEW.body), false);
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION unsent_texts_hold_update() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER unsent_texts_hold_update BEFORE UPDATE ON "unsent_texts" FOR EACH ROW EXECUTE FUNCTION unsent_texts_hold_update();--> statement-breakpoint
-- A context item its app changed, a mail thread merged from the Case mailbox included: under a
-- hold, its earlier words are kept first, as Slack's legal holds keep a message's earlier versions.
CREATE FUNCTION context_items_hold_update() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
  AS $fn$
BEGIN
  IF NEW.body IS DISTINCT FROM OLD.body OR NEW.title IS DISTINCT FROM OLD.title OR NEW.excerpt IS DISTINCT FROM OLD.excerpt THEN
    PERFORM keep_held_copy('context_item', OLD.id, OLD.organization_id,
      jsonb_build_object('title', OLD.title, 'excerpt', OLD.excerpt, 'body', OLD.body, 'url', OLD.url,
                         'occurred_at', OLD.occurred_at, 'content_hash', OLD.content_hash),
      OLD.updated_at, 0, 0, true);
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION context_items_hold_update() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER context_items_hold_update BEFORE UPDATE ON "context_items" FOR EACH ROW EXECUTE FUNCTION context_items_hold_update();--> statement-breakpoint
-- The disposal job's two removals, each by the Organization's System Actor alone, each recording
-- what it removed by id and SHA-256 in `disposals`, never the words. An unadded transcript goes
-- whole, unless a hold covers its Meeting or anything cites one of its segments (it was relied on,
-- 36 CFR 1222.12(c)); notes their writer deleted go one by one, each unless held. Answers the
-- disposal's id, or null when nothing went.
-- Placing a hold and every removal of its Organization's material take this lock in turn, so a
-- hold placed while a removal runs either commits first and is seen, or waits for it: the hold wins.
CREATE FUNCTION records_lock(p_organization_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public
  AS $fn$ BEGIN PERFORM pg_advisory_xact_lock(hashtextextended('ofrecord_holds:' || p_organization_id::text, 0)); END $fn$;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION records_lock(uuid) TO ofrecord_app;--> statement-breakpoint
CREATE FUNCTION records_require_system(p_organization_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $fn$
BEGIN
  IF p_organization_id IS NULL OR p_organization_id IS DISTINCT FROM session_organization_id()
     OR app_actor_id() IS DISTINCT FROM (SELECT o.system_actor_id FROM organizations o WHERE o.id = p_organization_id) THEN
    RAISE EXCEPTION 'Only the disposal job removes material.' USING ERRCODE = 'insufficient_privilege';
  END IF;
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION records_require_system(uuid) FROM PUBLIC;--> statement-breakpoint
CREATE FUNCTION dispose_transcript(p_disposal_id uuid, p_meeting_id uuid, p_class text, p_citation text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $fn$
DECLARE
  org uuid;
  ids uuid[];
  hashes text[];
  prev text;
BEGIN
  SELECT m.organization_id INTO org FROM meetings m WHERE m.id = p_meeting_id;
  PERFORM records_require_system(org);
  PERFORM records_lock(org);
  IF material_held('meeting', p_meeting_id) THEN RETURN NULL; END IF;
  prev := records_enter();
  IF NOT EXISTS (SELECT 1 FROM text_references r JOIN transcript_segments s ON s.id = r.target_id
                  WHERE r.target_kind = 'transcript_segment' AND s.meeting_id = p_meeting_id) THEN
    SELECT array_agg(s.id ORDER BY s.sequence), array_agg(records_sha256(s.text) ORDER BY s.sequence)
      INTO ids, hashes FROM transcript_segments s WHERE s.meeting_id = p_meeting_id;
  END IF;
  IF ids IS NOT NULL THEN
    DELETE FROM transcript_segments s WHERE s.meeting_id = p_meeting_id;
    INSERT INTO disposals (id, organization_id, subject_kind, meeting_id, retention_class, citation, count, subject_ids, hashes, created_by_actor_id)
    VALUES (p_disposal_id, org, 'transcript_segments', p_meeting_id, p_class, p_citation, cardinality(ids), ids, hashes, app_actor_id());
  END IF;
  PERFORM records_leave(prev);
  RETURN CASE WHEN ids IS NULL THEN NULL ELSE p_disposal_id END;
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION dispose_transcript(uuid, uuid, text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION dispose_transcript(uuid, uuid, text, text) TO ofrecord_app;--> statement-breakpoint
CREATE FUNCTION dispose_deleted_notes(p_disposal_id uuid, p_meeting_id uuid, p_before timestamptz, p_class text, p_citation text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $fn$
DECLARE
  org uuid;
  ids uuid[];
  hashes text[];
  prev text;
BEGIN
  SELECT m.organization_id INTO org FROM meetings m WHERE m.id = p_meeting_id;
  PERFORM records_require_system(org);
  PERFORM records_lock(org);
  prev := records_enter();
  SELECT array_agg(n.id ORDER BY n.id), array_agg(records_sha256(n.content::text) ORDER BY n.id)
    INTO ids, hashes FROM personal_notes n
   WHERE n.meeting_id = p_meeting_id AND n.deleted_at IS NOT NULL AND n.deleted_at < p_before
     AND n.added_document_version_id IS NULL AND NOT material_held('personal_notes', n.id);
  IF ids IS NOT NULL THEN
    DELETE FROM personal_notes n WHERE n.id = ANY(ids);
    INSERT INTO disposals (id, organization_id, subject_kind, meeting_id, retention_class, citation, count, subject_ids, hashes, created_by_actor_id)
    VALUES (p_disposal_id, org, 'personal_notes', p_meeting_id, p_class, p_citation, cardinality(ids), ids, hashes, app_actor_id());
  END IF;
  PERFORM records_leave(prev);
  RETURN CASE WHEN ids IS NULL THEN NULL ELSE p_disposal_id END;
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION dispose_deleted_notes(uuid, uuid, timestamptz, text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION dispose_deleted_notes(uuid, uuid, timestamptz, text, text) TO ofrecord_app;--> statement-breakpoint
-- A redaction that removes a segment's words, by a Member who attended the Meeting or captured it;
-- refused under a hold. Answers the SHA-256 of the words it removed.
CREATE FUNCTION redact_transcript_segment(p_segment_id uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $fn$
DECLARE
  seg record;
  prev text := records_enter();
BEGIN
  SELECT s.id, s.meeting_id, s.text, s.organization_id INTO seg FROM transcript_segments s
   WHERE s.id = p_segment_id AND s.organization_id = session_organization_id() AND s.redacted_at IS NULL FOR UPDATE;
  IF seg.id IS NULL OR NOT EXISTS (
      SELECT 1 FROM meeting_attendees a WHERE a.meeting_id = seg.meeting_id AND a.actor_id = app_actor_id() AND a.kind = 'member'
      UNION ALL SELECT 1 FROM meetings m WHERE m.id = seg.meeting_id AND m.capture_actor_id = app_actor_id()) THEN
    RAISE EXCEPTION 'That segment was not found.' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM records_lock(seg.organization_id);
  IF material_held('transcript_segment', seg.id) THEN
    RAISE EXCEPTION 'A legal hold covers this transcript, so its words cannot be removed.' USING ERRCODE = 'OFRHD';
  END IF;
  UPDATE transcript_segments SET text = '', redacted_at = now() WHERE id = seg.id;
  PERFORM records_leave(prev);
  RETURN records_sha256(seg.text);
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION redact_transcript_segment(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION redact_transcript_segment(uuid) TO ofrecord_app;--> statement-breakpoint
-- Everything a hold covers, by kind, id, its words as JSON, and its time: the candidates its scope
-- names, each kept only when the one hold check says this hold covers it, and the earlier words it
-- or another hold kept of them.
CREATE FUNCTION held_items(p_hold_id uuid) RETURNS TABLE (kind text, id uuid, content jsonb, at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $fn$
DECLARE
  h record;
  prev text := records_enter();
BEGIN
  SELECT * INTO h FROM legal_holds lh WHERE lh.id = p_hold_id;
  IF h.id IS NULL THEN PERFORM records_leave(prev); RETURN; END IF;
  RETURN QUERY
  WITH scoped_meetings AS (
    SELECT m.id FROM meetings m
     WHERE m.organization_id = h.organization_id
       AND (h.whole_organization OR m.id = ANY(h.meeting_ids)
         OR m.id IN (SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id = ANY(h.case_ids))
         OR m.id IN (SELECT a.meeting_id FROM meeting_attendees a WHERE a.actor_id = ANY(h.custodian_actor_ids))
         OR m.capture_actor_id = ANY(h.custodian_actor_ids) OR m.created_by_actor_id = ANY(h.custodian_actor_ids))
  ), candidates AS (
    SELECT 'transcript_segment'::text AS kind, s.id,
           jsonb_build_object('meeting_id', s.meeting_id, 'sequence', s.sequence, 'starts_ms', s.starts_ms,
             'ends_ms', s.ends_ms, 'speaker_label', s.speaker_label, 'speaker_actor_id', s.speaker_actor_id,
             'text', s.text, 'redacted_at', s.redacted_at) AS content, s.created_at AS at
      FROM transcript_segments s WHERE s.meeting_id IN (SELECT sm.id FROM scoped_meetings sm)
    UNION ALL
    SELECT 'personal_notes', n.id,
           jsonb_build_object('meeting_id', n.meeting_id, 'owner_actor_id', n.owner_actor_id, 'content', n.content,
             'deleted_at', n.deleted_at), n.updated_at
      FROM personal_notes n
     WHERE n.organization_id = h.organization_id
       AND (h.whole_organization OR n.meeting_id IN (SELECT sm.id FROM scoped_meetings sm)
         OR n.owner_actor_id = ANY(h.custodian_actor_ids))
    UNION ALL
    SELECT 'unsent_text', u.id,
           jsonb_build_object('actor_id', u.actor_id, 'place', u.place, 'case_id', u.case_id, 'record_id', u.record_id,
             'body', u.body), u.updated_at
      FROM unsent_texts u
     WHERE u.organization_id = h.organization_id
       AND (h.whole_organization OR u.case_id = ANY(h.case_ids) OR u.actor_id = ANY(h.custodian_actor_ids))
    UNION ALL
    SELECT 'context_item', ci.id,
           jsonb_build_object('source', ci.source, 'kind', ci.kind, 'url', ci.url, 'title', ci.title, 'excerpt', ci.excerpt,
             'body', ci.body, 'author_name', ci.author_name, 'occurred_at', ci.occurred_at, 'content_hash', ci.content_hash),
           ci.occurred_at
      FROM context_items ci
     WHERE ci.organization_id = h.organization_id
       AND (h.whole_organization OR ci.id IN (SELECT cl.context_item_id FROM context_links cl
                       WHERE cl.case_id = ANY(h.case_ids) OR cl.linked_by_actor_id = ANY(h.custodian_actor_ids))
         OR ci.author_actor_id = ANY(h.custodian_actor_ids) OR ci.created_by_actor_id = ANY(h.custodian_actor_ids))
    UNION ALL
    SELECT 'page_revision', r.id,
           jsonb_build_object('page_id', r.page_id, 'number', r.number, 'content', r.content, 'hash', r.hash), r.created_at
      FROM page_revisions r JOIN pages p ON p.id = r.page_id
     WHERE p.organization_id = h.organization_id
       AND (h.whole_organization OR p.case_id = ANY(h.case_ids) OR p.meeting_id = ANY(h.meeting_ids)
         OR r.created_by_actor_id = ANY(h.custodian_actor_ids))
  ), covered AS (
    SELECT c.* FROM candidates c WHERE p_hold_id = ANY(hold_ids_covering(c.kind, c.id))
  )
  SELECT c.kind, c.id, c.content, c.at FROM covered c
  UNION ALL
  SELECT 'held_copy', hc.id,
         jsonb_build_object('subject_kind', hc.subject_kind, 'subject_id', hc.subject_id, 'content', hc.content,
           'content_hash', hc.content_hash), hc.created_at
    FROM held_copies hc
   WHERE hc.organization_id = h.organization_id
     AND (p_hold_id = ANY(hc.legal_hold_ids) OR (hc.subject_kind, hc.subject_id) IN (SELECT c.kind, c.id FROM covered c));
  PERFORM records_leave(prev);
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION held_items(uuid) FROM PUBLIC;--> statement-breakpoint
-- The one way a records officer reads what a hold covers, private notes included: in force, of
-- their Organization, and with `org.records.manage`. It writes the export's row, every item's kind,
-- id, and SHA-256, before it answers any item.
CREATE FUNCTION read_held_material(p_hold_id uuid, p_export_id uuid)
    RETURNS TABLE (kind text, id uuid, content jsonb, sha256 text, at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $fn$
DECLARE
  h record;
  items jsonb;
  prev text;
BEGIN
  IF NOT holds_organization_permission('org.records.manage') OR app_actor_id() IS NULL THEN
    RAISE EXCEPTION 'Only a records officer exports what a hold covers.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT lh.id, lh.released_at INTO h FROM legal_holds lh
   WHERE lh.id = p_hold_id AND lh.organization_id = session_organization_id();
  IF h.id IS NULL THEN
    RAISE EXCEPTION 'That hold was not found.' USING ERRCODE = 'no_data_found';
  END IF;
  IF h.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'This hold was released, so it can no longer be exported.' USING ERRCODE = 'OFRHR';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('kind', i.kind, 'id', i.id, 'content', i.content,
           'sha256', records_sha256(i.content::text), 'at', i.at) ORDER BY i.kind, i.id), '[]'::jsonb)
    INTO items FROM held_items(p_hold_id) i;
  prev := records_enter();
  INSERT INTO hold_exports (id, organization_id, legal_hold_id, items, counts, created_by_actor_id)
  SELECT p_export_id, session_organization_id(), p_hold_id,
         COALESCE(jsonb_agg(jsonb_build_object('kind', x->>'kind', 'id', x->>'id', 'sha256', x->>'sha256')), '[]'::jsonb),
         COALESCE((SELECT jsonb_object_agg(g.k, g.n) FROM (
           SELECT y->>'kind' AS k, count(*) AS n FROM jsonb_array_elements(items) y GROUP BY 1) g), '{}'::jsonb),
         app_actor_id()
    FROM jsonb_array_elements(items) x;
  PERFORM records_leave(prev);
  RETURN QUERY SELECT x->>'kind', (x->>'id')::uuid, x->'content', x->>'sha256', (x->>'at')::timestamptz
    FROM jsonb_array_elements(items) x;
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION read_held_material(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION read_held_material(uuid, uuid) TO ofrecord_app;--> statement-breakpoint
-- The records officer's permission joins every Organization's built-in Admin Role.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "roles" SET permissions = array_append(permissions, 'org.records.manage')
 WHERE is_builtin AND name = 'Admin' AND NOT ('org.records.manage' = ANY(permissions));--> statement-breakpoint
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- What the Audit package prints of retention for a Case (docs/audit-package.md, Meetings and
-- pages): the holds that named it or one of its Meetings by the instant, released by then or not,
-- and its Meetings' transcripts the disposal job removed by then, each by id and SHA-256. Read
-- whoever generates the package, once the caller's own row security shows them the Case.
CREATE FUNCTION case_retention(p_case_id uuid, p_as_of timestamptz) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $fn$
DECLARE
  org uuid;
  met uuid[];
  result jsonb;
  prev text;
BEGIN
  SELECT c.organization_id INTO org FROM cases c WHERE c.id = p_case_id;
  IF org IS NULL THEN RETURN NULL; END IF;
  prev := records_enter();
  met := ARRAY(SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id = p_case_id);
  SELECT jsonb_build_object(
    'holds', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', h.id, 'name', h.name, 'kind', h.kind, 'reason', h.reason,
               'placed_at', h.created_at, 'placed_by_actor_id', h.created_by_actor_id,
               'released_at', CASE WHEN h.released_at <= p_as_of THEN h.released_at END,
               'released_by_actor_id', CASE WHEN h.released_at <= p_as_of THEN h.released_by_actor_id END,
               'whole_organization', h.whole_organization)
             ORDER BY h.created_at, h.id)
        FROM legal_holds h
       WHERE h.organization_id = org AND h.created_at <= p_as_of
         AND (h.whole_organization OR p_case_id = ANY(h.case_ids) OR h.meeting_ids && met)), '[]'::jsonb),
    'disposals', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', d.id, 'meeting_id', d.meeting_id, 'retention_class', d.retention_class,
               'citation', d.citation, 'count', d.count, 'subject_ids', to_jsonb(d.subject_ids),
               'hashes', to_jsonb(d.hashes), 'ran_at', d.created_at)
             ORDER BY d.created_at, d.id)
        FROM disposals d
       WHERE d.organization_id = org AND d.subject_kind = 'transcript_segments'
         AND d.meeting_id = ANY(met) AND d.created_at <= p_as_of), '[]'::jsonb))
    INTO result;
  PERFORM records_leave(prev);
  RETURN result;
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION case_retention(uuid, timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION case_retention(uuid, timestamptz) TO ofrecord_app;
