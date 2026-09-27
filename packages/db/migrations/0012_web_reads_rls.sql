-- Policies, grants, and triggers for the web reads (work package 9a), rendered by `pnpm --filter @ofrecord/db render events views` plus the hand-written parts below.
-- docs/data-model.md and docs/tenancy-and-authorization.md are the specification.

-- 1. The Projects where the session's Actor holds a named permission, through an active Member's
-- grant in force in a Project or Organization-wide, as the service reads it (packages/service,
-- permissions.ts); the System Actor holds every permission in every Project of its Organization.
-- An array, so a policy evaluates it once per statement, as it does `visible_project_ids()`.
CREATE FUNCTION permitted_project_ids(permission text) RETURNS uuid[]
  LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$
    SELECT ARRAY(
      SELECT rg.project_id
        FROM role_grants rg
        JOIN members m ON m.id = rg.member_id
        JOIN roles r ON r.id = rg.role_id
       WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
         AND rg.project_id IS NOT NULL AND permission = ANY(r.permissions)
         AND session_organization_id() IS NOT NULL
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id IN (
         SELECT rg.organization_id
           FROM role_grants rg
           JOIN members m ON m.id = rg.member_id
           JOIN roles r ON r.id = rg.role_id
          WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
            AND rg.project_id IS NULL AND permission = ANY(r.permissions)
            AND session_organization_id() IS NOT NULL)
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id = session_organization_id()
         AND EXISTS (SELECT 1 FROM actors a WHERE a.id = app_actor_id() AND a.kind = 'system')
    )
  $fn$;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION permitted_project_ids(text) TO ofrecord_app;--> statement-breakpoint

-- 2. An event is read as its subject's Project is: a Member sees the events of the Projects it can see and the Organization-level ones. The worker still reads across Organizations. A Case's event carries the Case's Project.
DROP POLICY "events_select" ON "events";--> statement-breakpoint
DROP POLICY "events_insert" ON "events";--> statement-breakpoint
CREATE POLICY "events_select" ON "events" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]) OR app_is_worker());--> statement-breakpoint
CREATE POLICY "events_insert" ON "events" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "events" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "events" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER events_owner_scope BEFORE INSERT OR UPDATE ON "events" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint

-- Events written before events carried their Project take their subject's (packages/db, backfills.ts, eventProjectBackfill).
ALTER TABLE "events" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "records" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "comments" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "process_versions" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_versions" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "events" e
   SET project_id = COALESCE(
         (SELECT c.project_id FROM "cases" c WHERE c.id = e.case_id),
         CASE
           WHEN e.type = 'record.updated' THEN (SELECT r.project_id FROM "records" r WHERE r.id = e.subject_id)
           WHEN e.type = 'comment.created' THEN (SELECT m.project_id FROM "comments" m WHERE m.id = e.subject_id)
           WHEN e.type = 'process_version.saved' THEN (SELECT v.project_id FROM "process_versions" v WHERE v.id = e.subject_id)
           WHEN e.type IN ('document_version.ready', 'document_version.failed') THEN (SELECT v.project_id FROM "document_versions" v WHERE v.id = e.subject_id)
         END)
 WHERE e.project_id IS NULL;--> statement-breakpoint
ALTER TABLE "events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "records" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "comments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "process_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- 3. A View is a preference. Its owner keeps a private View with read access alone; a shared View is changed or deleted by its owner with write access, or by anyone who manages the Project's definitions. Only the columns the service changes may be updated, so no one takes a View's ownership or moves it to another Project.
DROP POLICY "views_insert" ON "views";--> statement-breakpoint
DROP POLICY "views_update" ON "views";--> statement-breakpoint
CREATE POLICY "views_insert" ON "views" FOR INSERT WITH CHECK (owner_actor_id = app_actor_id() AND project_id = ANY((SELECT visible_project_ids())::uuid[]) AND ((NOT is_shared AND owner_actor_id = app_actor_id()) OR (is_shared AND ((owner_actor_id = app_actor_id() AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])))));--> statement-breakpoint
CREATE POLICY "views_update" ON "views" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND ((NOT is_shared AND owner_actor_id = app_actor_id()) OR (is_shared AND ((owner_actor_id = app_actor_id() AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[]))))) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND ((NOT is_shared AND owner_actor_id = app_actor_id()) OR (is_shared AND ((owner_actor_id = app_actor_id() AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])))));--> statement-breakpoint
CREATE POLICY "views_delete" ON "views" FOR DELETE USING (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND ((NOT is_shared AND owner_actor_id = app_actor_id()) OR (is_shared AND ((owner_actor_id = app_actor_id() AND project_id = ANY((SELECT permitted_project_ids('project.write'))::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.definitions.manage'))::uuid[])))));--> statement-breakpoint
REVOKE UPDATE ON "views" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "views" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (name, process_id, definition, definition_schema_version, is_shared) ON "views" TO ofrecord_app;--> statement-breakpoint

-- 4. An open pool Assignment records the Role it waits on: from the spec of a Requirement added by command, else from the Case's Process version.
-- Who it does not ask (`barred_actor_ids`) needs the engine, so rows written before keep none until the next command on their Case or a projection repair.
ALTER TABLE "assignments" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_requirements" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "process_versions" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "assignments" a
   SET assignee_role = COALESCE(
         cr.spec -> 'assignment' ->> 'role',
         (SELECT r -> 'assignment' ->> 'role'
            FROM jsonb_array_elements(pv.definition -> 'requirements') AS r
           WHERE r ->> 'id' = cr.requirement_id
           LIMIT 1))
  FROM "case_requirements" cr, "cases" c, "process_versions" pv
 WHERE cr.organization_id = a.organization_id AND cr.id = a.case_requirement_id
   AND c.organization_id = cr.organization_id AND c.id = cr.case_id
   AND pv.organization_id = c.organization_id AND pv.id = c.process_version_id
   AND a.assignee_actor_id IS NULL
   AND a.status = 'open';--> statement-breakpoint
ALTER TABLE "assignments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_requirements" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "process_versions" FORCE ROW LEVEL SECURITY;
