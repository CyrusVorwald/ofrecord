-- Editors' unsaved drafts on the server (wave 7, AU-11; DECISIONS.md, Process and form editor drafts
-- move to the server): kept as unsent words are, a person's own and outside the record, at the place
-- `version` on a Process, a Form, or a Policy, the draft of its next version as JSON, which may be
-- longer than words typed. Held, copied, and purged as every unsent row is. Policies and the
-- owner-scope trigger rendered by `pnpm --filter @ofrecord/db render unsent_texts`. Also the
-- decisions made under a policy version, which its page lists (AU-9).
ALTER TABLE "unsent_texts" DROP CONSTRAINT "unsent_texts_place_unique";--> statement-breakpoint
ALTER TABLE "unsent_texts" DROP CONSTRAINT "unsent_texts_subject_check";--> statement-breakpoint
ALTER TABLE "unsent_texts" DROP CONSTRAINT "unsent_texts_place_check";--> statement-breakpoint
ALTER TABLE "unsent_texts" DROP CONSTRAINT "unsent_texts_body_check";--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD COLUMN "form_id" uuid;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD COLUMN "policy_id" uuid;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_form_id_fk" FOREIGN KEY ("organization_id","form_id") REFERENCES "public"."forms"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_policy_id_fk" FOREIGN KEY ("organization_id","policy_id") REFERENCES "public"."policies"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "decisions_policy_version_ids_idx" ON "decisions" USING gin ("policy_version_ids");--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_place_unique" UNIQUE NULLS NOT DISTINCT("organization_id","actor_id","case_id","record_id","process_id","form_id","policy_id","place");--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_subject_check" CHECK (num_nonnulls("unsent_texts"."case_id", "unsent_texts"."record_id", "unsent_texts"."process_id", "unsent_texts"."form_id", "unsent_texts"."policy_id") = 1);--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_place_check" CHECK ((("unsent_texts"."case_id" is not null or "unsent_texts"."record_id" is not null) and "unsent_texts"."place" ~ '^(comment|reply:[0-9a-f-]{36}|reason:[A-Za-z0-9_-]{1,100}|asks:[A-Za-z0-9_-]{1,100})$') or ("unsent_texts"."process_id" is not null and "unsent_texts"."place" in ('intake', 'version')) or (("unsent_texts"."form_id" is not null or "unsent_texts"."policy_id" is not null) and "unsent_texts"."place" = 'version'));--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_body_check" CHECK (length("unsent_texts"."body") between 0 and 20000 or ("unsent_texts"."place" = 'version' and length("unsent_texts"."body") <= 200000));--> statement-breakpoint
DROP POLICY "unsent_texts_insert" ON "unsent_texts";--> statement-breakpoint
DROP POLICY "unsent_texts_update" ON "unsent_texts";--> statement-breakpoint
CREATE POLICY "unsent_texts_insert" ON "unsent_texts" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (case_id IS NULL OR case_id IN (SELECT id FROM cases)) AND (record_id IS NULL OR record_id IN (SELECT id FROM records)) AND (process_id IS NULL OR process_id IN (SELECT id FROM processes)) AND (form_id IS NULL OR form_id IN (SELECT id FROM forms)) AND (policy_id IS NULL OR policy_id IN (SELECT id FROM policies)) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "unsent_texts_update" ON "unsent_texts" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (case_id IS NULL OR case_id IN (SELECT id FROM cases)) AND (record_id IS NULL OR record_id IN (SELECT id FROM records)) AND (process_id IS NULL OR process_id IN (SELECT id FROM processes)) AND (form_id IS NULL OR form_id IN (SELECT id FROM forms)) AND (policy_id IS NULL OR policy_id IN (SELECT id FROM policies)) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "unsent_texts_select" ON "unsent_texts";--> statement-breakpoint
DROP POLICY "unsent_texts_delete" ON "unsent_texts";--> statement-breakpoint
-- An editor's draft of a definition waits for its save or Discard, never the 30-day purge.
CREATE POLICY "unsent_texts_select" ON "unsent_texts" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_is_worker()) AND updated_at < now() - interval '30 days' AND place <> 'version'));--> statement-breakpoint
CREATE POLICY "unsent_texts_delete" ON "unsent_texts" FOR DELETE USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_is_worker()) AND updated_at < now() - interval '30 days' AND place <> 'version'));--> statement-breakpoint
DROP TRIGGER unsent_texts_owner_scope ON "unsent_texts";--> statement-breakpoint
CREATE TRIGGER unsent_texts_owner_scope BEFORE INSERT OR UPDATE ON "unsent_texts" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'record_id', 'records', 'record', 'process_id', 'processes', 'process', 'form_id', 'forms', 'form', 'policy_id', 'policies', 'policy');--> statement-breakpoint
-- A held draft keeps which definition it was for, as a held intake keeps its Process (0127); and who
-- else keeps a draft of a definition, which its pages say, is read without its words. The records
-- role owns these, so it alone may replace them (0114).
GRANT CREATE ON SCHEMA public TO ofrecord_records;--> statement-breakpoint
SET ROLE ofrecord_records;--> statement-breakpoint
CREATE OR REPLACE FUNCTION unsent_texts_hold_update() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
BEGIN
  IF NEW.body IS DISTINCT FROM OLD.body AND OLD.body <> '' THEN
    PERFORM keep_held_copy('unsent_text', OLD.id, OLD.organization_id,
      jsonb_build_object('place', OLD.place, 'case_id', OLD.case_id, 'record_id', OLD.record_id,
        'process_id', OLD.process_id, 'form_id', OLD.form_id, 'policy_id', OLD.policy_id,
        'project_id', OLD.project_id, 'body', OLD.body),
      OLD.updated_at, length(OLD.body), length(NEW.body), false);
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION held_items(p_hold_id uuid) RETURNS TABLE (kind text, id uuid, content jsonb, at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
DECLARE
  h record;
BEGIN
  SELECT * INTO h FROM legal_holds lh WHERE lh.id = p_hold_id;
  IF h.id IS NULL THEN RETURN; END IF;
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
             'process_id', u.process_id, 'form_id', u.form_id, 'policy_id', u.policy_id, 'project_id', u.project_id, 'body', u.body), u.updated_at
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
END
$fn$;--> statement-breakpoint
-- Who else keeps an unsaved draft of one definition's next version, and when they last changed it,
-- never what it holds: the service asks only once row security shows the caller the definition and
-- they may save its versions.
CREATE FUNCTION version_draft_authors(p_process_id uuid, p_form_id uuid, p_policy_id uuid)
  RETURNS TABLE (actor_id uuid, updated_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
BEGIN
  RETURN QUERY
  SELECT u.actor_id, u.updated_at FROM unsent_texts u
   WHERE u.organization_id = session_organization_id() AND u.place = 'version' AND u.body <> ''
     AND u.actor_id IS DISTINCT FROM app_actor_id()
     AND num_nonnulls(p_process_id, p_form_id, p_policy_id) = 1
     AND (u.process_id = p_process_id OR u.form_id = p_form_id OR u.policy_id = p_policy_id)
   ORDER BY u.updated_at DESC;
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION version_draft_authors(uuid, uuid, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION version_draft_authors(uuid, uuid, uuid) TO ofrecord_app;--> statement-breakpoint
RESET ROLE;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM ofrecord_records;
