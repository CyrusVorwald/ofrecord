-- The records functions (docs/tenancy-and-authorization.md, The records functions; ADR 0018,
-- section 8). The helpers the owner keeps come first. The rest belong to ofrecord_records, which
-- creates them itself: it may create in the public schema only while it does so, so CREATE is
-- granted around them and revoked after, and the migrating role, a member with SET but without
-- INHERIT, becomes it for that span. Declared source of the baseline's security file; the catalog
-- test holds the migrations to it.

-- The disposal job's two removals, each by the Organization's System Actor alone, each recording
-- what it removed by id and SHA-256 in `disposals`, never the words. An unadded transcript goes
-- whole, unless a hold covers its Meeting or anything cites one of its segments (it was relied on,
-- 36 CFR 1222.12(c)); notes their writer deleted go one by one, each unless held. Answers the
-- disposal's id, or null when nothing went.
-- Placing a hold and every removal of its Organization's material take this lock in turn, so a
-- hold placed while a removal runs either commits first and is seen, or waits for it: the hold wins.
-- A removal holds it to the end of its transaction.
CREATE OR REPLACE FUNCTION public.records_lock(p_organization_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN PERFORM pg_advisory_xact_lock(hashtextextended('ofrecord_holds:' || p_organization_id::text, 0)); END $function$;
REVOKE ALL ON FUNCTION records_lock(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION records_lock(uuid) TO ofrecord_app;
GRANT EXECUTE ON FUNCTION records_lock(uuid) TO ofrecord_records;

-- What placing a hold, or changing where one stands, takes (PR 2's diff review, S1): the records
-- lock, so removals are waited for and wait, and then a lock of placement's own, whole, which
-- what keeps or passes over held words takes shared (`records_lock_shared`). So an edit waits for
-- a hold being placed, and never for a removal or redaction under way, nor for another edit.
CREATE OR REPLACE FUNCTION public.records_lock_placement(p_organization_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM records_lock(p_organization_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('ofrecord_hold_placement:' || p_organization_id::text, 0));
END
$function$;
REVOKE ALL ON FUNCTION records_lock_placement(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION records_lock_placement(uuid) TO ofrecord_app;

-- Placement's lock, shared (quality sweep, db C-3; PR 2's diff review, S1): what passes over or
-- keeps held words before it deletes or changes them, the purge of unsent words and every keeping
-- of earlier words, takes it before it judges the hold, so a hold being placed, which takes it
-- whole, is waited for and seen, while autosaves, purge rows, and removals never wait on one
-- another. A transaction that takes it must not take `records_lock` after it: a placement holding
-- that one and waiting for this one would deadlock against it.
CREATE OR REPLACE FUNCTION public.records_lock_shared(p_organization_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN PERFORM pg_advisory_xact_lock_shared(hashtextextended('ofrecord_hold_placement:' || p_organization_id::text, 0)); END $function$;
REVOKE ALL ON FUNCTION records_lock_shared(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION records_lock_shared(uuid) TO ofrecord_records;

CREATE OR REPLACE FUNCTION public.records_sha256(content text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN encode(sha256(convert_to(content, 'UTF8')), 'hex'); END $function$;

-- The words of an editor's document, every `text` in it, so a note's length is its words', not its markup's.
CREATE OR REPLACE FUNCTION public.records_words(doc jsonb)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN COALESCE((SELECT string_agg(t #>> '{}', ' ') FROM jsonb_path_query(doc, 'strict $.**.text') t), ''); END $function$;

GRANT CREATE ON SCHEMA public TO ofrecord_records;
SET ROLE ofrecord_records;

-- What the Audit package prints of a Case's retention (wave 6, slice F): every hold placed by the
-- instant that may reach the Case's material, each marked with how it applies, and its Meetings'
-- transcripts the disposal job removed. A hold applies to the whole `organization`, by `words`
-- alone (covering matching words anywhere in the Organization), by the `case`, by one of its
-- Meetings (`meeting`: it names the Meeting), by a `shared_meeting` (it names another Case linked
-- to one of its Meetings, so it reaches that Meeting's material, as the hold check's facets give a
-- Meeting every Case it is linked to; owner, 2026-11-01; told apart, PR 2's diff review, N4), by a
-- `shared_context` (it names another Case one of its context items is linked to, as the facets give
-- an item every Case it is linked to; PR 2's diff review, M1; named so, the owner's delegate,
-- 2026-11-07), or by a `custodian`: a person who took part in the Case, whose material of it the
-- hold check would reach (an attendee, capturer, or creator of one of its Meetings, the writer of
-- notes on one, of unsent words about it, or of one of its pages' revisions, and the author, adder,
-- or linker of its context, to this Case or any other). Whether a hold's words match anything is
-- not judged here, since it changes with every edit (owner decision 3, 2026-10-31; review ruling
-- 9). holds.test.ts holds the list to the hold check's facets.
CREATE OR REPLACE FUNCTION public.case_retention(p_case_id uuid, p_as_of timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  org uuid;
  met uuid[];
  met_cases uuid[];
  ctx_cases uuid[];
  people uuid[];
  result jsonb;
BEGIN
  SELECT c.organization_id INTO org FROM cases c
   WHERE c.id = p_case_id AND c.organization_id = session_organization_id();
  IF org IS NULL THEN RETURN NULL; END IF;
  met := ARRAY(SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id = p_case_id);
  -- Every Case its Meetings are linked to, this one included.
  met_cases := ARRAY(SELECT DISTINCT mc.case_id FROM meeting_cases mc WHERE mc.meeting_id = ANY(met));
  -- Every Case its context items are linked to, this one included.
  ctx_cases := ARRAY(SELECT DISTINCT cl2.case_id FROM context_links cl
                       JOIN context_links cl2 ON cl2.context_item_id = cl.context_item_id WHERE cl.case_id = p_case_id);
  people := ARRAY(
    SELECT x FROM (
      SELECT a.actor_id AS x FROM meeting_attendees a WHERE a.meeting_id = ANY(met)
      UNION SELECT m.capture_actor_id FROM meetings m WHERE m.id = ANY(met)
      UNION SELECT m.created_by_actor_id FROM meetings m WHERE m.id = ANY(met)
      UNION SELECT n.owner_actor_id FROM personal_notes n WHERE n.meeting_id = ANY(met)
      UNION SELECT u.actor_id FROM unsent_texts u WHERE u.case_id = p_case_id
      UNION SELECT r.created_by_actor_id FROM page_revisions r JOIN pages p ON p.id = r.page_id WHERE p.case_id = p_case_id
      UNION SELECT cl2.linked_by_actor_id FROM context_links cl
              JOIN context_links cl2 ON cl2.context_item_id = cl.context_item_id WHERE cl.case_id = p_case_id
      UNION SELECT ci.author_actor_id FROM context_items ci JOIN context_links cl ON cl.context_item_id = ci.id WHERE cl.case_id = p_case_id
      UNION SELECT ci.created_by_actor_id FROM context_items ci JOIN context_links cl ON cl.context_item_id = ci.id WHERE cl.case_id = p_case_id) q
    WHERE x IS NOT NULL);
  SELECT jsonb_build_object(
    'holds', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', h.id, 'name', h.name, 'kind', h.kind, 'reason', h.reason,
               'placed_at', h.created_at, 'placed_by_actor_id', h.created_by_actor_id,
               'released_at', CASE WHEN h.released_at <= p_as_of THEN h.released_at END,
               'released_by_actor_id', CASE WHEN h.released_at <= p_as_of THEN h.released_by_actor_id END,
               'applies', CASE WHEN h.whole_organization THEN 'organization'
                               WHEN hold_spans_organization(h) THEN 'words'
                               WHEN p_case_id = ANY(h.case_ids) THEN 'case'
                               WHEN h.meeting_ids && met THEN 'meeting'
                               WHEN h.case_ids && met_cases THEN 'shared_meeting'
                               WHEN h.case_ids && ctx_cases THEN 'shared_context'
                               ELSE 'custodian' END)
             ORDER BY h.created_at, h.id)
        FROM legal_holds h
       WHERE h.organization_id = org AND h.created_at <= p_as_of
         AND (hold_spans_organization(h) OR p_case_id = ANY(h.case_ids) OR h.meeting_ids && met
              OR h.case_ids && met_cases OR h.case_ids && ctx_cases
              OR h.custodian_actor_ids && people)), '[]'::jsonb),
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
  RETURN result;
END
$function$;
REVOKE ALL ON FUNCTION case_retention(uuid,timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION case_retention(uuid,timestamp with time zone) TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.chat_account_members(p_platform text, p_tenant text, p_user text)
 RETURNS TABLE(organization_id uuid, actor_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM set_config('app.records_chat_platform', coalesce(p_platform, ''), true);
  PERFORM set_config('app.records_chat_tenant', coalesce(p_tenant, ''), true);
  PERFORM set_config('app.records_chat_user', coalesce(p_user, ''), true);
  RETURN QUERY
    SELECT i.organization_id, i.actor_id FROM chat_identities i
     WHERE i.platform = p_platform AND i.tenant_id = p_tenant AND i.user_id = p_user AND i.revoked_at IS NULL
     ORDER BY i.created_at, i.id;
  PERFORM set_config('app.records_chat_platform', '', true);
  PERFORM set_config('app.records_chat_tenant', '', true);
  PERFORM set_config('app.records_chat_user', '', true);
END
$function$;
REVOKE ALL ON FUNCTION chat_account_members(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION chat_account_members(text,text,text) TO ofrecord_app;

-- The Organizations holding an OAuth refresh grace past its 30 seconds (runtime R1-7, review N4):
-- their ids alone, to the worker alone, which then clears each in that Organization's own session.
-- The worker reads no grant itself.
CREATE OR REPLACE FUNCTION public.oauth_grace_due()
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT app_is_worker() THEN
    RAISE EXCEPTION 'Only the worker asks which grants'' grace is over.' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT DISTINCT g.organization_id FROM oauth_grants g WHERE g.grace_until < now();
END
$function$;
REVOKE ALL ON FUNCTION oauth_grace_due() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION oauth_grace_due() TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.chat_workspace_organization(p_platform text, p_tenant text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  found uuid;
BEGIN
  PERFORM set_config('app.records_chat_platform', coalesce(p_platform, ''), true);
  PERFORM set_config('app.records_chat_tenant', coalesce(p_tenant, ''), true);
  SELECT w.organization_id INTO found FROM chat_workspaces w
   WHERE w.platform = p_platform AND w.tenant_id = p_tenant AND w.revoked_at IS NULL;
  PERFORM set_config('app.records_chat_platform', '', true);
  PERFORM set_config('app.records_chat_tenant', '', true);
  RETURN found;
END
$function$;
REVOKE ALL ON FUNCTION chat_workspace_organization(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION chat_workspace_organization(text,text) TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.context_items_hold_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.body IS DISTINCT FROM OLD.body OR NEW.title IS DISTINCT FROM OLD.title OR NEW.excerpt IS DISTINCT FROM OLD.excerpt THEN
    PERFORM keep_held_copy('context_item', OLD.id, OLD.organization_id,
      jsonb_build_object('title', OLD.title, 'excerpt', OLD.excerpt, 'body', OLD.body, 'url', OLD.url,
                         'occurred_at', OLD.occurred_at, 'content_hash', OLD.content_hash),
      OLD.updated_at, 0, 0, true);
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.dispose_deleted_notes(p_disposal_id uuid, p_meeting_id uuid, p_before timestamp with time zone, p_class text, p_citation text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  org uuid;
  ids uuid[];
  hashes text[];
BEGIN
  SELECT m.organization_id INTO org FROM meetings m WHERE m.id = p_meeting_id;
  PERFORM records_require_system(org);
  PERFORM records_lock(org);
  SELECT array_agg(n.id ORDER BY n.id), array_agg(records_sha256(n.content::text) ORDER BY n.id)
    INTO ids, hashes FROM personal_notes n
   WHERE n.meeting_id = p_meeting_id AND n.deleted_at IS NOT NULL AND n.deleted_at < p_before
     AND n.added_document_version_id IS NULL AND NOT material_held('personal_notes', n.id);
  IF ids IS NOT NULL THEN
    DELETE FROM personal_notes n WHERE n.id = ANY(ids);
    INSERT INTO disposals (id, organization_id, subject_kind, meeting_id, retention_class, citation, count, subject_ids, hashes, created_by_actor_id)
    VALUES (p_disposal_id, org, 'personal_notes', p_meeting_id, p_class, p_citation, cardinality(ids), ids, hashes, app_actor_id());
  END IF;
  RETURN CASE WHEN ids IS NULL THEN NULL ELSE p_disposal_id END;
END
$function$;
REVOKE ALL ON FUNCTION dispose_deleted_notes(uuid,uuid,timestamp with time zone,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dispose_deleted_notes(uuid,uuid,timestamp with time zone,text,text) TO ofrecord_app;

-- The Meetings the disposal job may have something to remove from (quality sweep, service B-7): an
-- unadded transcript nothing cites, or notes their writer deleted that were never added. When each
-- is due is the engine's rule, from the Meeting's Process version, and the job judges it; this
-- answers only which Meetings to judge, so it opens no transaction for one with nothing left. The
-- Organization's System Actor's alone, as the removals are.
CREATE OR REPLACE FUNCTION public.meetings_due_for_disposal()
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM records_require_system(session_organization_id());
  RETURN QUERY
  SELECT m.id FROM meetings m
   WHERE m.organization_id = session_organization_id()
     AND ((EXISTS (SELECT 1 FROM transcript_segments s WHERE s.meeting_id = m.id)
           AND NOT EXISTS (SELECT 1 FROM text_references r JOIN transcript_segments s ON s.id = r.target_id
                            WHERE r.target_kind = 'transcript_segment' AND s.meeting_id = m.id))
       OR EXISTS (SELECT 1 FROM personal_notes n
                   WHERE n.meeting_id = m.id AND n.deleted_at IS NOT NULL AND n.added_document_version_id IS NULL));
END
$function$;
REVOKE ALL ON FUNCTION meetings_due_for_disposal() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION meetings_due_for_disposal() TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.dispose_transcript(p_disposal_id uuid, p_meeting_id uuid, p_class text, p_citation text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  org uuid;
  ids uuid[];
  hashes text[];
BEGIN
  SELECT m.organization_id INTO org FROM meetings m WHERE m.id = p_meeting_id;
  PERFORM records_require_system(org);
  PERFORM records_lock(org);
  IF material_held('meeting', p_meeting_id) THEN RETURN NULL; END IF;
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
  RETURN CASE WHEN ids IS NULL THEN NULL ELSE p_disposal_id END;
END
$function$;
REVOKE ALL ON FUNCTION dispose_transcript(uuid,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dispose_transcript(uuid,uuid,text,text) TO ofrecord_app;

-- Where a hold reaches across its Organization (quality sweep, db C-2): a whole-organization hold,
-- and a hold by words alone, which names no Case, Meeting, or person and so matches its words
-- anywhere. The one statement of that scope, read by the hold check, the export, and a Case's
-- retention record.
CREATE OR REPLACE FUNCTION public.hold_spans_organization(h legal_holds)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN h.whole_organization
      OR (h.search_terms IS NOT NULL AND cardinality(h.case_ids) + cardinality(h.meeting_ids) + cardinality(h.custodian_actor_ids) = 0);
END
$function$;
REVOKE ALL ON FUNCTION hold_spans_organization(legal_holds) FROM PUBLIC;

-- What a hold covers, for its export: the hold check's rule (`hold_ids_covering`) applied once,
-- over the candidates of every kind, rather than called for each (quality sweep, db C-19), so a
-- whole organization's year of transcripts exports within one statement. Each kind's facets are
-- material_facets': a segment's and a note's day is its Meeting's start; a note's person is its
-- writer alone; words are material_text's. holds.test.ts holds the two equal, item by item.
CREATE OR REPLACE FUNCTION public.held_items(p_hold_id uuid)
 RETURNS TABLE(kind text, id uuid, content jsonb, at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  h legal_holds;
  everywhere boolean;
  in_force boolean;
  zone text;
  terms tsquery;
BEGIN
  SELECT * INTO h FROM legal_holds lh WHERE lh.id = p_hold_id;
  IF h.id IS NULL THEN RETURN; END IF;
  everywhere := hold_spans_organization(h);
  in_force := h.released_at IS NULL OR (h.released_at > now() - interval '30 days' AND h.protection_ended_at IS NULL);
  SELECT s.calendar_time_zone INTO zone FROM organization_settings s WHERE s.organization_id = h.organization_id;
  zone := COALESCE(zone, 'UTC');
  IF h.search_terms IS NOT NULL THEN terms := websearch_to_tsquery('english'::regconfig, h.search_terms); END IF;
  RETURN QUERY
  WITH scoped_meetings AS (
    SELECT m.id FROM meetings m
     WHERE m.organization_id = h.organization_id
       AND (everywhere OR m.id = ANY(h.meeting_ids)
         OR m.id IN (SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id = ANY(h.case_ids))
         OR m.id IN (SELECT a.meeting_id FROM meeting_attendees a WHERE a.actor_id = ANY(h.custodian_actor_ids))
         OR m.capture_actor_id = ANY(h.custodian_actor_ids) OR m.created_by_actor_id = ANY(h.custodian_actor_ids))
  ), candidates AS (
    SELECT 'transcript_segment'::text AS kind, s.id,
           jsonb_build_object('meeting_id', s.meeting_id, 'sequence', s.sequence, 'starts_ms', s.starts_ms,
             'ends_ms', s.ends_ms, 'speaker_label', s.speaker_label, 'speaker_actor_id', s.speaker_actor_id,
             'text', s.text, 'redacted_at', s.redacted_at) AS content, s.created_at AS at,
           mt.starts_at AS day_at, s.text AS words
      FROM transcript_segments s JOIN meetings mt ON mt.id = s.meeting_id
     WHERE s.meeting_id IN (SELECT sm.id FROM scoped_meetings sm)
    UNION ALL
    SELECT 'personal_notes', n.id,
           jsonb_build_object('meeting_id', n.meeting_id, 'owner_actor_id', n.owner_actor_id, 'content', n.content,
             'deleted_at', n.deleted_at), n.updated_at,
           mt.starts_at, jsonb_path_query_array(n.content, 'strict $.**.text')::text
      FROM personal_notes n JOIN meetings mt ON mt.id = n.meeting_id
     WHERE n.organization_id = h.organization_id
       AND (everywhere OR n.meeting_id = ANY(h.meeting_ids)
         OR n.meeting_id IN (SELECT mc.meeting_id FROM meeting_cases mc WHERE mc.case_id = ANY(h.case_ids))
         OR n.owner_actor_id = ANY(h.custodian_actor_ids))
    UNION ALL
    SELECT 'unsent_text', u.id,
           jsonb_build_object('actor_id', u.actor_id, 'place', u.place, 'case_id', u.case_id, 'record_id', u.record_id,
             'process_id', u.process_id, 'form_id', u.form_id, 'policy_id', u.policy_id, 'object_id', u.object_id, 'project_id', u.project_id, 'body', u.body), u.updated_at,
           u.updated_at, u.body
      FROM unsent_texts u
     WHERE u.organization_id = h.organization_id
       AND (everywhere OR u.case_id = ANY(h.case_ids) OR u.actor_id = ANY(h.custodian_actor_ids))
    UNION ALL
    SELECT 'context_item', ci.id,
           jsonb_build_object('source', ci.source, 'kind', ci.kind, 'url', ci.url, 'title', ci.title, 'excerpt', ci.excerpt,
             'body', ci.body, 'author_name', ci.author_name, 'occurred_at', ci.occurred_at, 'content_hash', ci.content_hash),
           ci.occurred_at, ci.occurred_at, ci.title || ' ' || coalesce(ci.body, '')
      FROM context_items ci
     WHERE ci.organization_id = h.organization_id
       AND (everywhere OR ci.id IN (SELECT cl.context_item_id FROM context_links cl
                       WHERE cl.case_id = ANY(h.case_ids) OR cl.linked_by_actor_id = ANY(h.custodian_actor_ids))
         OR ci.author_actor_id = ANY(h.custodian_actor_ids) OR ci.created_by_actor_id = ANY(h.custodian_actor_ids))
    UNION ALL
    SELECT 'page_revision', r.id,
           jsonb_build_object('page_id', r.page_id, 'number', r.number, 'content', r.content, 'hash', r.hash), r.created_at,
           r.created_at, jsonb_path_query_array(r.content, 'strict $.**.text')::text
      FROM page_revisions r JOIN pages p ON p.id = r.page_id
     WHERE p.organization_id = h.organization_id
       AND (everywhere OR p.case_id = ANY(h.case_ids) OR p.meeting_id = ANY(h.meeting_ids)
         OR r.created_by_actor_id = ANY(h.custodian_actor_ids))
  ), covered AS (
    SELECT c.kind, c.id, c.content, c.at FROM candidates c
     WHERE in_force
       AND (h.starts_on IS NULL OR (c.day_at AT TIME ZONE zone)::date >= h.starts_on)
       AND (h.ends_on IS NULL OR (c.day_at AT TIME ZONE zone)::date <= h.ends_on)
       AND (terms IS NULL OR to_tsvector('english'::regconfig, coalesce(c.words, '')) @@ terms)
  )
  SELECT c.kind, c.id, c.content, c.at FROM covered c
  UNION ALL
  SELECT 'held_copy', hc.id,
         jsonb_build_object('subject_kind', hc.subject_kind, 'subject_id', hc.subject_id, 'content', hc.content,
           'content_hash', hc.content_hash), hc.created_at
    FROM held_copies hc
   WHERE hc.organization_id = h.organization_id
     AND (p_hold_id = ANY(hc.legal_hold_ids) OR (hc.subject_kind, hc.subject_id) IN (SELECT c.kind, c.id FROM covered c));
END
$function$;
REVOKE ALL ON FUNCTION held_items(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.hold_ids_covering(p_kind text, p_id uuid)
 RETURNS uuid[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  f record;
  zone text;
  day date;
  found uuid[] := '{}';
  words tsvector;
BEGIN
  SELECT * INTO f FROM public.material_facets(p_kind, p_id);
  -- The records role sees only the session's holds, so a session could judge nothing held of an
  -- item it cannot bind to its own Organization: unbound, another Organization's (which a worker's
  -- policy may show), or none it can see. It is refused instead, and nothing it would delete or
  -- change goes (quality sweep, db C-1): no hold seen never means no hold.
  IF public.session_organization_id() IS NULL OR f.organization_id IS DISTINCT FROM public.session_organization_id() THEN
    RAISE EXCEPTION 'A legal hold is judged only in a session of its Organization.' USING ERRCODE = 'insufficient_privilege';
  END IF;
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
       AND (public.hold_spans_organization(h) OR h.case_ids && f.case_ids OR h.meeting_ids && f.meeting_ids
            OR h.custodian_actor_ids && f.people)
       AND (h.search_terms IS NULL OR words @@ websearch_to_tsquery('english'::regconfig, h.search_terms))
       AND (h.starts_on IS NULL OR day >= h.starts_on)
       AND (h.ends_on IS NULL OR day <= h.ends_on)
     ORDER BY h.id);
  RETURN found;
END
$function$;
REVOKE ALL ON FUNCTION hold_ids_covering(text,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.keep_held_copy(p_kind text, p_id uuid, p_organization_id uuid, p_content jsonb, p_changed_at timestamp with time zone, p_old_length integer, p_new_length integer, p_always boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  covering uuid[];
BEGIN
  PERFORM records_lock_shared(p_organization_id);
  covering := hold_ids_covering(p_kind, p_id);
  IF cardinality(covering) = 0 THEN RETURN; END IF;
  IF NOT p_always AND p_changed_at > now() - interval '10 minutes' AND p_new_length * 2 >= p_old_length THEN
    RETURN;
  END IF;
  INSERT INTO held_copies (id, organization_id, subject_kind, subject_id, legal_hold_ids, content, content_hash, created_by_actor_id)
  VALUES (uuidv7(), p_organization_id, p_kind, p_id, covering, p_content, records_sha256(p_content::text),
          COALESCE(app_actor_id(), (SELECT o.system_actor_id FROM organizations o WHERE o.id = p_organization_id)));
END
$function$;
REVOKE ALL ON FUNCTION keep_held_copy(text,uuid,uuid,jsonb,timestamp with time zone,integer,integer,boolean) FROM PUBLIC;

-- The records functions, each now without the variable, run as the records role.
CREATE OR REPLACE FUNCTION public.material_facets(p_kind text, p_id uuid, OUT organization_id uuid, OUT case_ids uuid[], OUT meeting_ids uuid[], OUT people uuid[], OUT at timestamp with time zone)
 RETURNS record
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  m uuid;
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
END
$function$;
REVOKE ALL ON FUNCTION material_facets(text,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.material_held(p_kind text, p_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN RETURN cardinality(hold_ids_covering(p_kind, p_id)) > 0; END $function$;
REVOKE ALL ON FUNCTION material_held(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION material_held(text,uuid) TO ofrecord_app;

-- A hold by words (wave 6 fixes; DECISIONS.md, a hold by words is a standing query): the words an
-- item of material holds, read by the records role under its own Organization's policies, so the
-- one hold check (`hold_ids_covering`) matches a hold's terms against the item as it is when it
-- would be deleted or changed, covering what was written after the hold was placed too.
CREATE OR REPLACE FUNCTION public.material_text(p_kind text, p_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
$function$;
REVOKE ALL ON FUNCTION material_text(text,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.personal_notes_hold_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.read_held_material(p_hold_id uuid, p_export_id uuid)
 RETURNS TABLE(kind text, id uuid, content jsonb, sha256 text, at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  h record;
  items jsonb;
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
  INSERT INTO hold_exports (id, organization_id, legal_hold_id, items, counts, created_by_actor_id)
  SELECT p_export_id, session_organization_id(), p_hold_id,
         COALESCE(jsonb_agg(jsonb_build_object('kind', x->>'kind', 'id', x->>'id', 'sha256', x->>'sha256')), '[]'::jsonb),
         COALESCE((SELECT jsonb_object_agg(g.k, g.n) FROM (
           SELECT y->>'kind' AS k, count(*) AS n FROM jsonb_array_elements(items) y GROUP BY 1) g), '{}'::jsonb),
         app_actor_id()
    FROM jsonb_array_elements(items) x;
  RETURN QUERY SELECT x->>'kind', (x->>'id')::uuid, x->'content', x->>'sha256', (x->>'at')::timestamptz
    FROM jsonb_array_elements(items) x;
END
$function$;
REVOKE ALL ON FUNCTION read_held_material(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_held_material(uuid,uuid) TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.records_require_system(p_organization_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_organization_id IS NULL OR p_organization_id IS DISTINCT FROM session_organization_id()
     OR app_actor_id() IS DISTINCT FROM (SELECT o.system_actor_id FROM organizations o WHERE o.id = p_organization_id) THEN
    RAISE EXCEPTION 'Only the disposal job removes material.' USING ERRCODE = 'insufficient_privilege';
  END IF;
END
$function$;
REVOKE ALL ON FUNCTION records_require_system(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.redact_transcript_segment(p_segment_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  seg record;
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
  RETURN records_sha256(seg.text);
END
$function$;
REVOKE ALL ON FUNCTION redact_transcript_segment(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION redact_transcript_segment(uuid) TO ofrecord_app;

CREATE OR REPLACE FUNCTION public.unsent_texts_hold_delete()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  -- The purge runs per Organization as its System Actor: a row of any other Organization, or any
  -- row in an unbound session, is passed over, since only its own Organization's session judges it.
  IF OLD.organization_id IS DISTINCT FROM session_organization_id() THEN RETURN NULL; END IF;
  PERFORM records_lock_shared(OLD.organization_id);
  IF material_held('unsent_text', OLD.id) THEN RETURN NULL; END IF;
  RETURN OLD;
END
$function$;

CREATE OR REPLACE FUNCTION public.unsent_texts_hold_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.body IS DISTINCT FROM OLD.body AND OLD.body <> '' THEN
    PERFORM keep_held_copy('unsent_text', OLD.id, OLD.organization_id,
      jsonb_build_object('place', OLD.place, 'case_id', OLD.case_id, 'record_id', OLD.record_id,
        'process_id', OLD.process_id, 'form_id', OLD.form_id, 'policy_id', OLD.policy_id, 'object_id', OLD.object_id,
        'project_id', OLD.project_id, 'body', OLD.body),
      OLD.updated_at, length(OLD.body), length(NEW.body), false);
  END IF;
  RETURN NEW;
END
$function$;

-- Who else keeps an unsaved draft of one definition's next version, and when they last changed it,
-- never what it holds: the service asks only once row security shows the caller the definition and
-- they may save its versions.
CREATE OR REPLACE FUNCTION public.version_draft_authors(p_process_id uuid, p_form_id uuid, p_policy_id uuid)
 RETURNS TABLE(actor_id uuid, updated_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN QUERY
  SELECT u.actor_id, u.updated_at FROM unsent_texts u
   WHERE u.organization_id = session_organization_id() AND u.place = 'version' AND u.body <> ''
     AND u.actor_id IS DISTINCT FROM app_actor_id()
     AND num_nonnulls(p_process_id, p_form_id, p_policy_id) = 1
     AND (u.process_id = p_process_id OR u.form_id = p_form_id OR u.policy_id = p_policy_id)
   ORDER BY u.updated_at DESC;
END
$function$;
REVOKE ALL ON FUNCTION version_draft_authors(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION version_draft_authors(uuid,uuid,uuid) TO ofrecord_app;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM ofrecord_records;
