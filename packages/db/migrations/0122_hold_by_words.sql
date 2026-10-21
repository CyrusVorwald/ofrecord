ALTER TABLE "legal_holds" DROP CONSTRAINT "legal_holds_scope_check";--> statement-breakpoint
ALTER TABLE "legal_holds" ADD COLUMN "search_terms" text;--> statement-breakpoint
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_search_terms_length_check" CHECK ("legal_holds"."search_terms" is null or length("legal_holds"."search_terms") between 1 and 500);--> statement-breakpoint
ALTER TABLE "legal_holds" ADD CONSTRAINT "legal_holds_scope_check" CHECK (case when "legal_holds"."whole_organization" then cardinality("legal_holds"."case_ids") + cardinality("legal_holds"."meeting_ids") + cardinality("legal_holds"."custodian_actor_ids") = 0 when "legal_holds"."search_terms" is not null then cardinality("legal_holds"."case_ids") + cardinality("legal_holds"."meeting_ids") + cardinality("legal_holds"."custodian_actor_ids") between 0 and 300 else cardinality("legal_holds"."case_ids") + cardinality("legal_holds"."meeting_ids") + cardinality("legal_holds"."custodian_actor_ids") between 1 and 300 end);--> statement-breakpoint
-- A hold by words (wave 6 fixes; DECISIONS.md, a hold by words is a standing query): the words an
-- item of material holds, read by the records role under its own Organization's policies, so the
-- one hold check (`hold_ids_covering`) matches a hold's terms against the item as it is when it
-- would be deleted or changed, covering what was written after the hold was placed too.
CREATE OR REPLACE FUNCTION material_text(p_kind text, p_id uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
DECLARE
  words text;
BEGIN
  IF p_kind = 'transcript_segment' THEN
    SELECT s.text INTO words FROM public.transcript_segments s WHERE s.id = p_id;
  ELSIF p_kind = 'meeting' THEN
    SELECT string_agg(s.text, ' ' ORDER BY s.sequence) INTO words
      FROM public.transcript_segments s WHERE s.meeting_id = p_id;
  ELSIF p_kind = 'personal_notes' THEN
    SELECT jsonb_path_query_array(n.content, 'strict $.**.text')::text INTO words
      FROM public.personal_notes n WHERE n.id = p_id;
  ELSIF p_kind = 'unsent_text' THEN
    SELECT u.body INTO words FROM public.unsent_texts u WHERE u.id = p_id;
  ELSIF p_kind = 'context_item' THEN
    SELECT ci.title || ' ' || coalesce(ci.body, '') INTO words FROM public.context_items ci WHERE ci.id = p_id;
  ELSIF p_kind = 'page_revision' THEN
    SELECT jsonb_path_query_array(r.content, 'strict $.**.text')::text INTO words
      FROM public.page_revisions r WHERE r.id = p_id;
  END IF;
  RETURN coalesce(words, '');
END
$fn$;--> statement-breakpoint
-- A function's new owner needs CREATE on its schema for the moment it takes it (0114 revokes it after).
GRANT CREATE ON SCHEMA public TO ofrecord_records;--> statement-breakpoint
-- Run by the hold check alone, never by the app: its words are read for no one else.
REVOKE EXECUTE ON FUNCTION material_text(text, uuid) FROM PUBLIC;--> statement-breakpoint
ALTER FUNCTION material_text(text, uuid) OWNER TO ofrecord_records;--> statement-breakpoint
-- The records role owns the hold check, so it alone may replace it (0114).
SET ROLE ofrecord_records;--> statement-breakpoint
CREATE OR REPLACE FUNCTION hold_ids_covering(p_kind text, p_id uuid) RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
DECLARE
  f record;
  zone text;
  day date;
  found uuid[] := '{}';
  words tsvector;
BEGIN
  -- The records role sees only the session's Organization, so an unbound session could judge
  -- nothing held: it is refused instead, and nothing it would delete or change goes.
  IF public.session_organization_id() IS NULL THEN
    RAISE EXCEPTION 'A legal hold is judged only in a session of its Organization.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO f FROM public.material_facets(p_kind, p_id);
  IF f.organization_id IS NULL THEN RETURN found; END IF;
  SELECT s.calendar_time_zone INTO zone FROM public.organization_settings s WHERE s.organization_id = f.organization_id;
  day := (f.at AT TIME ZONE COALESCE(zone, 'UTC'))::date;
  -- The item's words, read once and only when a hold of the Organization names terms.
  IF EXISTS (SELECT 1 FROM public.legal_holds h WHERE h.organization_id = f.organization_id AND h.search_terms IS NOT NULL) THEN
    words := to_tsvector('english'::regconfig, public.material_text(p_kind, p_id));
  END IF;
  found := ARRAY(
    SELECT h.id FROM public.legal_holds h
     WHERE h.organization_id = f.organization_id
       AND (h.released_at IS NULL OR (h.released_at > now() - interval '30 days' AND h.protection_ended_at IS NULL))
       AND (h.whole_organization OR h.case_ids && f.case_ids OR h.meeting_ids && f.meeting_ids
            OR h.custodian_actor_ids && f.people
            -- Words alone hold across the Organization.
            OR (h.search_terms IS NOT NULL AND cardinality(h.case_ids) + cardinality(h.meeting_ids) + cardinality(h.custodian_actor_ids) = 0))
       AND (h.search_terms IS NULL OR words @@ websearch_to_tsquery('english'::regconfig, h.search_terms))
       AND (h.starts_on IS NULL OR day >= h.starts_on)
       AND (h.ends_on IS NULL OR day <= h.ends_on)
     ORDER BY h.id);
  RETURN found;
END
$fn$;--> statement-breakpoint
RESET ROLE;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM ofrecord_records;
