-- An administration write refused by the database raises, its permission in the update policy's new-row check with its USING at the row's Organization, rather than matching no row (ADR 0008, section 1; owner, 2026-11-07).
DROP POLICY "organizations_update" ON "organizations";--> statement-breakpoint
CREATE POLICY "organizations_update" ON "organizations" FOR UPDATE USING (id = (SELECT session_organization_id())) WITH CHECK (id = (SELECT session_organization_id()) AND (SELECT holds_organization_permission('org.manage')));--> statement-breakpoint
DROP POLICY "roles_update" ON "roles";--> statement-breakpoint
CREATE POLICY "roles_update" ON "roles" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK ((SELECT holds_organization_permission('org.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "role_grants_update" ON "role_grants";--> statement-breakpoint
CREATE POLICY "role_grants_update" ON "role_grants" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (((SELECT holds_organization_permission('org.members.manage')) OR (project_id = ANY((SELECT permitted_project_ids('project.manage'))::uuid[]) AND role_id = ANY(ARRAY(SELECT r.id FROM roles r WHERE array_to_string(r.permissions, ' ') !~ '(^| )org[.]')))) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "join_domains_update" ON "join_domains";--> statement-breakpoint
CREATE POLICY "join_domains_update" ON "join_domains" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK ((SELECT holds_organization_permission('org.manage')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
DROP POLICY "installations_update" ON "installations";--> statement-breakpoint
CREATE POLICY "installations_update" ON "installations" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (((SELECT holds_organization_permission('org.manage')) OR actor_id = (SELECT app_actor_id())) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
-- A Case cites only a Document of its own Project or of the Organization: its Evidence and its opens of a cited Version name the Document as an owner (DECISIONS.md, A Case cites only a Document of its own Project or of the Organization).
DROP TRIGGER "evidence_owner_scope" ON "evidence";--> statement-breakpoint
CREATE TRIGGER evidence_owner_scope BEFORE INSERT OR UPDATE ON "evidence" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same', 'document_id', 'documents', 'document', 'or_organization');--> statement-breakpoint
DROP TRIGGER "case_opens_owner_scope" ON "case_opens";--> statement-breakpoint
CREATE TRIGGER case_opens_owner_scope BEFORE INSERT OR UPDATE ON "case_opens" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'same', 'document_id', 'documents', 'document', 'or_organization');--> statement-breakpoint
-- A hold on another Case that shares a context item with this one is marked `shared_context`, as one that shares a Meeting is `shared_meeting` (DECISIONS.md, A hold on another case says what the two cases share).
GRANT CREATE ON SCHEMA public TO ofrecord_records;--> statement-breakpoint
SET ROLE ofrecord_records;--> statement-breakpoint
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
$function$;--> statement-breakpoint
REVOKE ALL ON FUNCTION case_retention(uuid,timestamp with time zone) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION case_retention(uuid,timestamp with time zone) TO ofrecord_app;--> statement-breakpoint
RESET ROLE;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM ofrecord_records;
