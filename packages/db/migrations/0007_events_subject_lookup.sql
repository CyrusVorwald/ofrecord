-- An event read through its subject's own row asks event_subject_ids(kind) once per statement, one step of the events read's plan where each subject's own policy written inline cost ten or more, and readable_import_ids() becomes its import branch (sql/session.sql; policies.ts, eventSubjectRules; quality, lane events).
CREATE OR REPLACE FUNCTION public.event_subject_ids(subject_kind text)
 RETURNS uuid[]
 LANGUAGE plpgsql
 STABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$ BEGIN
  CASE subject_kind
    WHEN 'document' THEN RETURN ARRAY(SELECT id FROM documents);
    WHEN 'document_version' THEN RETURN ARRAY(SELECT id FROM document_versions);
    WHEN 'record' THEN RETURN ARRAY(SELECT id FROM records);
    WHEN 'comment' THEN RETURN ARRAY(SELECT id FROM comments);
    WHEN 'draft' THEN RETURN ARRAY(SELECT id FROM drafts);
    WHEN 'meeting' THEN RETURN ARRAY(SELECT id FROM meetings);
    WHEN 'transcript' THEN RETURN ARRAY(
      SELECT a.meeting_id FROM meeting_attendees a
       WHERE a.actor_id = (SELECT app_actor_id()) AND a.kind = 'member'
         AND a.meeting_id IN (SELECT id FROM meetings));
    WHEN 'export' THEN RETURN ARRAY(SELECT id FROM exports);
    WHEN 'import' THEN RETURN ARRAY(SELECT id FROM import_jobs);
  END CASE;
END $function$;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION event_subject_ids(text) TO ofrecord_app;--> statement-breakpoint
DROP POLICY "events_select" ON "events";--> statement-breakpoint
CREATE POLICY "events_select" ON "events" FOR SELECT USING (((created_by_actor_id = (SELECT app_actor_id()) AND type NOT IN ('notification.created', 'inbox_state.changed')) OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) OR type LIKE ANY (ARRAY['case.%', 'assignment.%', 'notice.%', 'evidence.%', 'definition.%', 'audit\_package.%', 'check\_run.%', 'member.%', 'role\_grant.%', 'role.%', 'delegation.%', 'project.%', 'organization.%', 'installation.%', 'webhook.%', 'page.%', 'context.%']) OR (type LIKE 'document.%' AND (subject_id IN (SELECT unnest((SELECT event_subject_ids('document'))::uuid[])))) OR (type LIKE 'document\_version.%' AND (subject_id IN (SELECT unnest((SELECT event_subject_ids('document_version'))::uuid[])))) OR (type LIKE 'record.%' AND (subject_id IN (SELECT unnest((SELECT event_subject_ids('record'))::uuid[])))) OR (type LIKE 'comment.%' AND (subject_id IN (SELECT unnest((SELECT event_subject_ids('comment'))::uuid[])))) OR (type LIKE 'draft.%' AND (subject_id IN (SELECT unnest((SELECT event_subject_ids('draft'))::uuid[])))) OR (type LIKE 'meeting.%' AND (subject_id IN (SELECT unnest((SELECT event_subject_ids('meeting'))::uuid[])))) OR (type LIKE 'transcript.%' AND (subject_id IN (SELECT unnest((SELECT event_subject_ids('transcript'))::uuid[])))) OR (type LIKE 'view.%' AND ((payload->>'shared')::boolean OR (payload->>'owner_actor_id')::uuid = (SELECT app_actor_id()))) OR (type LIKE ANY (ARRAY['notification.%', 'inbox\_state.%', 'preferences.%', 'brief.%']) AND ((payload->>'actor_id')::uuid = (SELECT app_actor_id()))) OR (type LIKE 'export.%' AND (subject_id IN (SELECT unnest((SELECT event_subject_ids('export'))::uuid[])))) OR (type LIKE 'import.%' AND (subject_id IN (SELECT unnest((SELECT event_subject_ids('import'))::uuid[]))))) AND ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR (((case_id IS NULL AND (type NOT LIKE 'audit\_package.%' OR subject_id IN (SELECT id FROM audit_packages))) OR case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])))) OR (SELECT app_is_worker()));--> statement-breakpoint
DROP FUNCTION public.readable_import_ids();
