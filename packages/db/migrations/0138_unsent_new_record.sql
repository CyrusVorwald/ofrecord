-- New record's draft kept on the server as unsent words (wave 7, OR-9): an Object's place `new`, the
-- form's values as JSON, its writer's alone, cleared when the record is made, held, copied, and
-- purged as every unsent row is. Policies and the owner-scope trigger rendered by
-- `pnpm --filter @ofrecord/db render unsent_texts`; the held copy names the Object. Also an index on
-- `processes.object_id`, which what uses an Object's Attributes reads (OR-10), and a Party's Name
-- required in every Organization.
ALTER TABLE "unsent_texts" DROP CONSTRAINT "unsent_texts_place_unique";--> statement-breakpoint
ALTER TABLE "unsent_texts" DROP CONSTRAINT "unsent_texts_subject_check";--> statement-breakpoint
ALTER TABLE "unsent_texts" DROP CONSTRAINT "unsent_texts_place_check";--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD COLUMN "object_id" uuid;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_object_id_fk" FOREIGN KEY ("organization_id","object_id") REFERENCES "public"."objects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "processes_object_id_idx" ON "processes" USING btree ("object_id");--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_place_unique" UNIQUE NULLS NOT DISTINCT("organization_id","actor_id","case_id","record_id","process_id","form_id","policy_id","object_id","place");--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_subject_check" CHECK (num_nonnulls("unsent_texts"."case_id", "unsent_texts"."record_id", "unsent_texts"."process_id", "unsent_texts"."form_id", "unsent_texts"."policy_id", "unsent_texts"."object_id") = 1);--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_place_check" CHECK ((("unsent_texts"."case_id" is not null or "unsent_texts"."record_id" is not null) and "unsent_texts"."place" ~ '^(comment|reply:[0-9a-f-]{36}|reason:[A-Za-z0-9_-]{1,100}|asks:[A-Za-z0-9_-]{1,100})$') or ("unsent_texts"."process_id" is not null and "unsent_texts"."place" in ('intake', 'version')) or (("unsent_texts"."form_id" is not null or "unsent_texts"."policy_id" is not null) and "unsent_texts"."place" = 'version') or ("unsent_texts"."object_id" is not null and "unsent_texts"."place" = 'new'));--> statement-breakpoint
DROP POLICY "unsent_texts_insert" ON "unsent_texts";--> statement-breakpoint
DROP POLICY "unsent_texts_update" ON "unsent_texts";--> statement-breakpoint
CREATE POLICY "unsent_texts_insert" ON "unsent_texts" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (case_id IS NULL OR case_id IN (SELECT id FROM cases)) AND (record_id IS NULL OR record_id IN (SELECT id FROM records)) AND (process_id IS NULL OR process_id IN (SELECT id FROM processes)) AND (form_id IS NULL OR form_id IN (SELECT id FROM forms)) AND (policy_id IS NULL OR policy_id IN (SELECT id FROM policies)) AND (object_id IS NULL OR object_id IN (SELECT id FROM objects)) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "unsent_texts_update" ON "unsent_texts" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (case_id IS NULL OR case_id IN (SELECT id FROM cases)) AND (record_id IS NULL OR record_id IN (SELECT id FROM records)) AND (process_id IS NULL OR process_id IN (SELECT id FROM processes)) AND (form_id IS NULL OR form_id IN (SELECT id FROM forms)) AND (policy_id IS NULL OR policy_id IN (SELECT id FROM policies)) AND (object_id IS NULL OR object_id IN (SELECT id FROM objects)) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP TRIGGER unsent_texts_owner_scope ON "unsent_texts";--> statement-breakpoint
CREATE TRIGGER unsent_texts_owner_scope BEFORE INSERT OR UPDATE ON "unsent_texts" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'record_id', 'records', 'record', 'process_id', 'processes', 'process', 'form_id', 'forms', 'form', 'policy_id', 'policies', 'policy', 'object_id', 'objects', 'object');--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO ofrecord_records;--> statement-breakpoint
SET ROLE ofrecord_records;--> statement-breakpoint
CREATE OR REPLACE FUNCTION unsent_texts_hold_update() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $fn$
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
             'process_id', u.process_id, 'form_id', u.form_id, 'policy_id', u.policy_id, 'object_id', u.object_id, 'project_id', u.project_id, 'body', u.body), u.updated_at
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
RESET ROLE;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM ofrecord_records;--> statement-breakpoint
-- A Party is named (wave 7, OR-9): its built-in Name is required in every Organization, as the
-- bootstrap now makes it, so no Party reads as "Party" and no Case about one is titled by nothing.
-- A constraint is not added: a Party made nameless before this is left for people to name, and
-- changing another of its values still works, since a change names only what it sends (review N5).
UPDATE attributes a
   SET is_required = true
  FROM objects o
 WHERE o.id = a.object_id AND o.slug = 'party' AND o.is_builtin AND o.project_id IS NULL
   AND a.slug = 'name' AND a.is_builtin AND NOT a.is_required;
