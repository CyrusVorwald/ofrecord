-- Roles, functions, row-level security, grants, and triggers for the Phase 1 schema.
-- Written from packages/db/src/grants.ts; docs/tenancy-and-authorization.md and docs/security.md
-- are the specification. Every statement is separated by a breakpoint so a failure names one statement.

-- 1. Roles. Created when absent (a managed instance may pre-create them), never with LOGIN,
-- SUPERUSER, or BYPASSRLS. Membership is granted to the migrating role where it holds the admin
-- option, so it can SET ROLE in tests; elsewhere the grant is made out of band.
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ofrecord_app') THEN
    CREATE ROLE ofrecord_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ofrecord_sql') THEN
    CREATE ROLE ofrecord_sql NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  BEGIN
    IF NOT pg_has_role(current_user, 'ofrecord_app', 'MEMBER') THEN
      EXECUTE format('GRANT ofrecord_app TO %I', current_user);
    END IF;
    IF NOT pg_has_role(current_user, 'ofrecord_sql', 'MEMBER') THEN
      EXECUTE format('GRANT ofrecord_sql TO %I', current_user);
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'ofrecord: the migrating role cannot grant itself ofrecord_app or ofrecord_sql; grant them out of band if SET ROLE is needed.';
  END;
END
$do$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO ofrecord_app;--> statement-breakpoint

-- 2. Foreign keys drizzle-orm cannot express. Deferred so an Organization and its system Actor, or
-- a command and the rows it creates, are written in one transaction with ids minted up front.
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_created_by_actor_id_fk" FOREIGN KEY (id, created_by_actor_id) REFERENCES "actors"(organization_id, id) DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_system_actor_id_fk" FOREIGN KEY (id, system_actor_id) REFERENCES "actors"(organization_id, id) DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "actors" ADD CONSTRAINT "actors_created_by_actor_id_fk" FOREIGN KEY (organization_id, created_by_actor_id) REFERENCES "actors"(organization_id, id) DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_case_requirement_id_fk" FOREIGN KEY (organization_id, case_requirement_id) REFERENCES "case_requirements"(organization_id, id) DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_decision_id_fk" FOREIGN KEY (organization_id, decision_id) REFERENCES "decisions"(organization_id, id) DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "case_history" ADD CONSTRAINT "case_history_attribute_value_id_fk" FOREIGN KEY (organization_id, attribute_value_id) REFERENCES "attribute_values"(organization_id, id) DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint

-- 3. Session settings and the set-producing functions. Settings are read through NULLIF because a
-- pooled connection returns an empty string after a reset. The session is bound: app.organization_id
-- counts only when app.actor_id names an enabled Actor of that Organization, so a mismatched pair
-- sees nothing. The functions run with invoker rights and read the grant tables under their own
-- policies, in the same snapshot as the data. Their bodies contain subqueries, so the planner never
-- inlines them into a per-row expression.
CREATE FUNCTION app_actor_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, public
  AS $fn$ SELECT NULLIF(current_setting('app.actor_id', true), '')::uuid $fn$;--> statement-breakpoint
CREATE FUNCTION app_organization_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, public
  AS $fn$ SELECT NULLIF(current_setting('app.organization_id', true), '')::uuid $fn$;--> statement-breakpoint
CREATE FUNCTION app_is_worker() RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE SET search_path = pg_catalog, public
  AS $fn$ SELECT current_setting('app.worker', true) = 'on' $fn$;--> statement-breakpoint
CREATE FUNCTION session_organization_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$
    SELECT a.organization_id
      FROM actors a
     WHERE a.id = app_actor_id()
       AND a.organization_id = app_organization_id()
       AND a.disabled_at IS NULL
  $fn$;--> statement-breakpoint
CREATE FUNCTION visible_organization_ids() RETURNS uuid[]
  LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$
    SELECT ARRAY(
      SELECT session_organization_id() WHERE session_organization_id() IS NOT NULL
      UNION
      SELECT rg.organization_id
        FROM role_grants rg
        JOIN members m ON m.id = rg.member_id
       WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
         AND session_organization_id() IS NOT NULL
    )
  $fn$;--> statement-breakpoint
CREATE FUNCTION visible_project_ids() RETURNS uuid[]
  LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$
    SELECT ARRAY(
      SELECT rg.project_id
        FROM role_grants rg
        JOIN members m ON m.id = rg.member_id
       WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
         AND rg.project_id IS NOT NULL AND session_organization_id() IS NOT NULL
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id IN (
         SELECT rg.organization_id
           FROM role_grants rg
           JOIN members m ON m.id = rg.member_id
          WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
            AND rg.project_id IS NULL AND session_organization_id() IS NOT NULL)
    )
  $fn$;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_actor_id(), app_organization_id(), app_is_worker(), session_organization_id(), visible_organization_ids(), visible_project_ids() TO ofrecord_app;--> statement-breakpoint

-- 4. Row-level security on every table, forced so the owner is bound too. Policies name no role:
-- the owner sees rows only with the same settings, which keeps definer-rights triggers honest.
ALTER TABLE "organizations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organizations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "projects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "projects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "actors" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "actors" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "members" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "roles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "role_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "role_grants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "objects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "objects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attributes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attributes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "records" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "records" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attribute_values" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attribute_values" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "processes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "processes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "process_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "process_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_requirements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_requirements" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assignments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assignments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_types" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_types" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "renditions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "renditions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "files" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "forms" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "forms" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "form_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "form_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "form_responses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "form_responses" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "evidence" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "evidence" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "policies" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "policies" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "policy_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "policy_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_history" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "decisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "decisions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "comments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "comments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "views" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "views" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "magic_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "magic_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "jobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- 5. Policies. One each for SELECT and INSERT; UPDATE where the role may update; DELETE on jobs only.
-- organizations and actors read on the raw settings because the session binding is derived from
-- them; a page with no session yet reads one Organization by slug, one Member by identity provider
-- claims, and one magic link by hash, and may record a sign-in failure.
CREATE POLICY "organizations_select" ON "organizations" FOR SELECT USING (id = app_organization_id() OR slug = NULLIF(current_setting('app.organization_slug', true), ''));--> statement-breakpoint
CREATE POLICY "organizations_insert" ON "organizations" FOR INSERT WITH CHECK (id = app_organization_id() AND system_actor_id = app_actor_id());--> statement-breakpoint
CREATE POLICY "organizations_update" ON "organizations" FOR UPDATE USING (id = session_organization_id()) WITH CHECK (id = session_organization_id());--> statement-breakpoint
CREATE POLICY "projects_select" ON "projects" FOR SELECT USING (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "projects_insert" ON "projects" FOR INSERT WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "projects_update" ON "projects" FOR UPDATE USING (organization_id = session_organization_id()) WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "actors_select" ON "actors" FOR SELECT USING (organization_id = app_organization_id());--> statement-breakpoint
CREATE POLICY "actors_insert" ON "actors" FOR INSERT WITH CHECK (organization_id = app_organization_id() AND (organization_id = session_organization_id() OR (id = app_actor_id() AND id = (SELECT system_actor_id FROM organizations WHERE id = app_organization_id()))));--> statement-breakpoint
CREATE POLICY "actors_update" ON "actors" FOR UPDATE USING (organization_id = session_organization_id()) WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "members_select" ON "members" FOR SELECT USING (organization_id = session_organization_id() OR (app_actor_id() IS NULL AND organization_id = app_organization_id() AND idp_issuer = NULLIF(current_setting('app.idp_issuer', true), '') AND idp_subject = NULLIF(current_setting('app.idp_subject', true), '')));--> statement-breakpoint
CREATE POLICY "members_insert" ON "members" FOR INSERT WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "members_update" ON "members" FOR UPDATE USING (organization_id = session_organization_id()) WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "roles_select" ON "roles" FOR SELECT USING (organization_id = ANY((SELECT visible_organization_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "roles_insert" ON "roles" FOR INSERT WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "roles_update" ON "roles" FOR UPDATE USING (organization_id = session_organization_id()) WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "role_grants_select" ON "role_grants" FOR SELECT USING (organization_id = session_organization_id() OR member_id IN (SELECT id FROM members WHERE actor_id = app_actor_id()));--> statement-breakpoint
CREATE POLICY "role_grants_insert" ON "role_grants" FOR INSERT WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "role_grants_update" ON "role_grants" FOR UPDATE USING (organization_id = session_organization_id()) WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "objects_select" ON "objects" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "objects_insert" ON "objects" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "objects_update" ON "objects" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "attributes_select" ON "attributes" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "attributes_insert" ON "attributes" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "attributes_update" ON "attributes" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "records_select" ON "records" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "records_insert" ON "records" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "records_update" ON "records" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "attribute_values_select" ON "attribute_values" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "attribute_values_insert" ON "attribute_values" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "attribute_values_update" ON "attribute_values" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "processes_select" ON "processes" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "processes_insert" ON "processes" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "processes_update" ON "processes" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "process_versions_select" ON "process_versions" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "process_versions_insert" ON "process_versions" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "cases_select" ON "cases" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "cases_insert" ON "cases" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "cases_update" ON "cases" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "case_requirements_select" ON "case_requirements" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "case_requirements_insert" ON "case_requirements" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "case_requirements_update" ON "case_requirements" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "assignments_select" ON "assignments" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "assignments_insert" ON "assignments" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "assignments_update" ON "assignments" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "document_types_select" ON "document_types" FOR SELECT USING (organization_id = ANY((SELECT visible_organization_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "document_types_insert" ON "document_types" FOR INSERT WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "document_types_update" ON "document_types" FOR UPDATE USING (organization_id = session_organization_id()) WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "documents_select" ON "documents" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "documents_insert" ON "documents" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "documents_update" ON "documents" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "document_versions_select" ON "document_versions" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "document_versions_insert" ON "document_versions" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "document_versions_update" ON "document_versions" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "renditions_select" ON "renditions" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "renditions_insert" ON "renditions" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "files_select" ON "files" FOR SELECT USING (organization_id = session_organization_id() AND (created_by_actor_id = app_actor_id() OR id IN (SELECT file_id FROM document_versions) OR id IN (SELECT file_id FROM renditions WHERE file_id IS NOT NULL)));--> statement-breakpoint
CREATE POLICY "files_insert" ON "files" FOR INSERT WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "forms_select" ON "forms" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "forms_insert" ON "forms" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "forms_update" ON "forms" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "form_versions_select" ON "form_versions" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "form_versions_insert" ON "form_versions" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "form_responses_select" ON "form_responses" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "form_responses_insert" ON "form_responses" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "evidence_select" ON "evidence" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "evidence_insert" ON "evidence" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "policies_select" ON "policies" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "policies_insert" ON "policies" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "policies_update" ON "policies" FOR UPDATE USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "policy_versions_select" ON "policy_versions" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "policy_versions_insert" ON "policy_versions" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "case_history_select" ON "case_history" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "case_history_insert" ON "case_history" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "decisions_select" ON "decisions" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "decisions_insert" ON "decisions" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "decisions_update" ON "decisions" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "comments_select" ON "comments" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "comments_insert" ON "comments" FOR INSERT WITH CHECK ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "comments_update" ON "comments" FOR UPDATE USING (author_actor_id = app_actor_id() AND ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (author_actor_id = app_actor_id() AND ((project_id IS NULL AND organization_id = session_organization_id()) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "views_select" ON "views" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND (is_shared OR owner_actor_id = app_actor_id()));--> statement-breakpoint
CREATE POLICY "views_insert" ON "views" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND owner_actor_id = app_actor_id());--> statement-breakpoint
CREATE POLICY "views_update" ON "views" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND owner_actor_id = app_actor_id()) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]) AND owner_actor_id = app_actor_id());--> statement-breakpoint
CREATE POLICY "magic_links_select" ON "magic_links" FOR SELECT USING (organization_id = session_organization_id() OR (app_actor_id() IS NULL AND token_hash = NULLIF(current_setting('app.magic_link_hash', true), '')));--> statement-breakpoint
CREATE POLICY "magic_links_insert" ON "magic_links" FOR INSERT WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "magic_links_update" ON "magic_links" FOR UPDATE USING (organization_id = session_organization_id()) WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "audit_events_select" ON "audit_events" FOR SELECT USING (organization_id = ANY((SELECT visible_organization_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "audit_events_insert" ON "audit_events" FOR INSERT WITH CHECK (organization_id = session_organization_id() OR (app_actor_id() IS NULL AND organization_id = app_organization_id()));--> statement-breakpoint
CREATE POLICY "events_select" ON "events" FOR SELECT USING (organization_id = ANY((SELECT visible_organization_ids())::uuid[]) OR app_is_worker());--> statement-breakpoint
CREATE POLICY "events_insert" ON "events" FOR INSERT WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "jobs_select" ON "jobs" FOR SELECT USING (organization_id = session_organization_id() OR app_is_worker());--> statement-breakpoint
CREATE POLICY "jobs_insert" ON "jobs" FOR INSERT WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
CREATE POLICY "jobs_update" ON "jobs" FOR UPDATE USING (organization_id = session_organization_id() OR app_is_worker()) WITH CHECK (organization_id = session_organization_id() OR app_is_worker());--> statement-breakpoint
CREATE POLICY "jobs_delete" ON "jobs" FOR DELETE USING (completed_at IS NOT NULL AND (organization_id = session_organization_id() OR app_is_worker()));--> statement-breakpoint

-- 6. Grants for the application role, exactly the matrix in docs/data-model.md. Append-only tables
-- carry an explicit REVOKE so the statement an auditor looks for is here.
GRANT SELECT, INSERT, UPDATE ON "organizations" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "projects" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "actors" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "members" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "roles" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "role_grants" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "objects" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "attributes" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "records" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "attribute_values" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (active_until) ON "attribute_values" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "processes" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "process_versions" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "process_versions" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "cases" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "case_requirements" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "assignments" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "document_types" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "documents" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "document_versions" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (status, failure_reason) ON "document_versions" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "renditions" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "renditions" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "files" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "files" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "forms" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "form_versions" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "form_versions" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "form_responses" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "form_responses" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "evidence" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "evidence" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "policies" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "policy_versions" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "policy_versions" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "case_history" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "case_history" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "decisions" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (superseded_by_history_id) ON "decisions" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "comments" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (deleted_at) ON "comments" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "views" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "magic_links" TO ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "audit_events" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "audit_events" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "events" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "events" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "jobs" TO ofrecord_app;--> statement-breakpoint

-- 7. Triggers. Messages are plain language; they can surface through the API.

-- A row's scope equals its owner's (docs/data-model.md, Denormalized scope).
CREATE FUNCTION enforce_owner_scope() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE
  -- Arguments come in triples: the column naming the owner, the owner's table, and a label for messages.
  -- The first non-null owner column decides; the row's organization_id and project_id must equal the owner's.
  -- The owner is read under the session's own policies, so an owner the session cannot see is not found.
  i int := 0;
  owner_id uuid;
  owner_organization_id uuid;
  owner_project_id uuid;
  owner_found boolean;
BEGIN
  WHILE i < TG_NARGS LOOP
    EXECUTE format('SELECT ($1).%I', TG_ARGV[i]) INTO owner_id USING NEW;
    IF owner_id IS NOT NULL THEN
      EXECUTE format('SELECT true, organization_id, project_id FROM %I WHERE id = $1', TG_ARGV[i + 1])
        INTO owner_found, owner_organization_id, owner_project_id USING owner_id;
      IF owner_found IS NOT TRUE THEN
        RAISE EXCEPTION 'The % this row belongs to cannot be found.', TG_ARGV[i + 2] USING ERRCODE = 'foreign_key_violation';
      END IF;
      IF NEW.organization_id IS DISTINCT FROM owner_organization_id OR NEW.project_id IS DISTINCT FROM owner_project_id THEN
        RAISE EXCEPTION 'This row must be in the same organization and project as its %.', TG_ARGV[i + 2] USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END IF;
    i := i + 3;
  END LOOP;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER records_owner_scope BEFORE INSERT OR UPDATE ON "records" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('object_id', 'objects', 'object');--> statement-breakpoint
CREATE TRIGGER attributes_owner_scope BEFORE INSERT OR UPDATE ON "attributes" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('object_id', 'objects', 'object', 'process_id', 'processes', 'process');--> statement-breakpoint
CREATE TRIGGER process_versions_owner_scope BEFORE INSERT OR UPDATE ON "process_versions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('process_id', 'processes', 'process');--> statement-breakpoint
CREATE TRIGGER form_versions_owner_scope BEFORE INSERT OR UPDATE ON "form_versions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('form_id', 'forms', 'form');--> statement-breakpoint
CREATE TRIGGER policy_versions_owner_scope BEFORE INSERT OR UPDATE ON "policy_versions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('policy_id', 'policies', 'policy');--> statement-breakpoint
CREATE TRIGGER document_versions_owner_scope BEFORE INSERT OR UPDATE ON "document_versions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('document_id', 'documents', 'document');--> statement-breakpoint
CREATE TRIGGER renditions_owner_scope BEFORE INSERT OR UPDATE ON "renditions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('document_version_id', 'document_versions', 'version');--> statement-breakpoint
CREATE TRIGGER cases_owner_scope BEFORE INSERT OR UPDATE ON "cases" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('process_id', 'processes', 'process');--> statement-breakpoint
CREATE TRIGGER case_history_owner_scope BEFORE INSERT OR UPDATE ON "case_history" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER case_requirements_owner_scope BEFORE INSERT OR UPDATE ON "case_requirements" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER assignments_owner_scope BEFORE INSERT OR UPDATE ON "assignments" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER decisions_owner_scope BEFORE INSERT OR UPDATE ON "decisions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER evidence_owner_scope BEFORE INSERT OR UPDATE ON "evidence" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER attribute_values_owner_scope BEFORE INSERT OR UPDATE ON "attribute_values" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('record_id', 'records', 'record', 'case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER comments_owner_scope BEFORE INSERT OR UPDATE ON "comments" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'record_id', 'records', 'record');--> statement-breakpoint

-- updated_at is maintained here, not by the service.
CREATE FUNCTION set_updated_at() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER organizations_set_updated_at BEFORE UPDATE ON "organizations" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER projects_set_updated_at BEFORE UPDATE ON "projects" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER actors_set_updated_at BEFORE UPDATE ON "actors" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER members_set_updated_at BEFORE UPDATE ON "members" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER roles_set_updated_at BEFORE UPDATE ON "roles" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER role_grants_set_updated_at BEFORE UPDATE ON "role_grants" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER objects_set_updated_at BEFORE UPDATE ON "objects" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER attributes_set_updated_at BEFORE UPDATE ON "attributes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER records_set_updated_at BEFORE UPDATE ON "records" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER processes_set_updated_at BEFORE UPDATE ON "processes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER cases_set_updated_at BEFORE UPDATE ON "cases" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER case_requirements_set_updated_at BEFORE UPDATE ON "case_requirements" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER assignments_set_updated_at BEFORE UPDATE ON "assignments" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER document_types_set_updated_at BEFORE UPDATE ON "document_types" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER documents_set_updated_at BEFORE UPDATE ON "documents" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER forms_set_updated_at BEFORE UPDATE ON "forms" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER policies_set_updated_at BEFORE UPDATE ON "policies" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER views_set_updated_at BEFORE UPDATE ON "views" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER magic_links_set_updated_at BEFORE UPDATE ON "magic_links" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER jobs_set_updated_at BEFORE UPDATE ON "jobs" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- History is numbered without gaps and the Case carries the last sequence (docs/data-model.md).
CREATE FUNCTION case_history_number() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE
  last_sequence bigint;
BEGIN
  SELECT version INTO last_sequence FROM cases WHERE id = NEW.case_id FOR UPDATE;
  IF last_sequence IS NULL THEN
    RAISE EXCEPTION 'The case this row belongs to cannot be found.' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW.sequence <> last_sequence + 1 THEN
    RAISE EXCEPTION 'History entries must be numbered in order. The next number is %.', last_sequence + 1 USING ERRCODE = 'check_violation';
  END IF;
  UPDATE cases SET version = NEW.sequence WHERE id = NEW.case_id;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER case_history_number BEFORE INSERT ON "case_history" FOR EACH ROW EXECUTE FUNCTION case_history_number();--> statement-breakpoint

-- A job never changes Organization, kind, or payload; a worker may only claim, retry, and complete it.
CREATE FUNCTION jobs_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF (NEW.id, NEW.organization_id, NEW.kind, NEW.payload, NEW.created_at, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.kind, OLD.payload, OLD.created_at, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'A job cannot be changed. Only its schedule, lock, attempts, and completion can.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER jobs_guard_update BEFORE UPDATE ON "jobs" FOR EACH ROW EXECUTE FUNCTION jobs_guard_update();--> statement-breakpoint

-- Column-restricted tables (docs/security.md).
CREATE FUNCTION attribute_values_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF (NEW.id, NEW.organization_id, NEW.project_id, NEW.attribute_id, NEW.record_id, NEW.case_id, NEW.value,
      NEW.ordinal, NEW.active_from, NEW.channel, NEW.history_id, NEW.created_at, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.project_id, OLD.attribute_id, OLD.record_id, OLD.case_id, OLD.value,
      OLD.ordinal, OLD.active_from, OLD.channel, OLD.history_id, OLD.created_at, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'A value cannot be changed. Set a new value instead.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.enforced_unique IS DISTINCT FROM OLD.enforced_unique THEN
    -- Only the uniqueness trigger on attributes reaches here; the application role has no grant on this column.
    IF NEW.active_until IS DISTINCT FROM OLD.active_until THEN
      RAISE EXCEPTION 'A value cannot be changed. Set a new value instead.' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.active_until IS NOT NULL THEN
    RAISE EXCEPTION 'A value that has been closed cannot change.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.active_until IS NULL THEN
    RAISE EXCEPTION 'A value can only be closed once.' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.active_until < NEW.active_from THEN
    RAISE EXCEPTION 'A value cannot close before it started.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER attribute_values_guard_update BEFORE UPDATE ON "attribute_values" FOR EACH ROW EXECUTE FUNCTION attribute_values_guard_update();--> statement-breakpoint
CREATE FUNCTION attribute_values_set_enforced_unique() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
DECLARE
  unique_attribute boolean;
BEGIN
  SELECT is_unique INTO unique_attribute FROM attributes WHERE id = NEW.attribute_id;
  IF unique_attribute IS NULL THEN
    RAISE EXCEPTION 'The attribute for this value cannot be found.' USING ERRCODE = 'foreign_key_violation';
  END IF;
  NEW.enforced_unique := unique_attribute;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER attribute_values_set_enforced_unique BEFORE INSERT ON "attribute_values" FOR EACH ROW EXECUTE FUNCTION attribute_values_set_enforced_unique();--> statement-breakpoint
CREATE FUNCTION attributes_apply_uniqueness() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $fn$
BEGIN
  -- Runs as the owner, who is bound by the same policies under the acting session's settings.
  UPDATE attribute_values
     SET enforced_unique = NEW.is_unique
   WHERE attribute_id = NEW.id AND active_until IS NULL AND enforced_unique IS DISTINCT FROM NEW.is_unique;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION attributes_apply_uniqueness() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER attributes_apply_uniqueness AFTER UPDATE OF is_unique ON "attributes" FOR EACH ROW WHEN (OLD.is_unique IS DISTINCT FROM NEW.is_unique) EXECUTE FUNCTION attributes_apply_uniqueness();--> statement-breakpoint
CREATE FUNCTION decisions_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF OLD.superseded_by_history_id IS NOT NULL OR NEW.superseded_by_history_id IS NULL THEN
    RAISE EXCEPTION 'A decision cannot be changed. It can be superseded once.' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.project_id, NEW.case_id, NEW.case_requirement_id, NEW.history_id,
      NEW.requirement_name_snapshot, NEW.outcome, NEW.effect, NEW.actor_id, NEW.actor_display_name_snapshot,
      NEW.authority, NEW.on_behalf_of_actor_id, NEW.channel, NEW.rationale, NEW.evidence_ids, NEW.policy_version_ids,
      NEW.due_at_snapshot, NEW.occurred_at, NEW.created_at, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.project_id, OLD.case_id, OLD.case_requirement_id, OLD.history_id,
      OLD.requirement_name_snapshot, OLD.outcome, OLD.effect, OLD.actor_id, OLD.actor_display_name_snapshot,
      OLD.authority, OLD.on_behalf_of_actor_id, OLD.channel, OLD.rationale, OLD.evidence_ids, OLD.policy_version_ids,
      OLD.due_at_snapshot, OLD.occurred_at, OLD.created_at, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'A decision cannot be changed. It can be superseded once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER decisions_guard_update BEFORE UPDATE ON "decisions" FOR EACH ROW EXECUTE FUNCTION decisions_guard_update();--> statement-breakpoint
CREATE FUNCTION document_versions_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF (NEW.id, NEW.organization_id, NEW.project_id, NEW.document_id, NEW.version_number, NEW.file_id, NEW.source,
      NEW.source_item_id, NEW.source_version, NEW.source_account, NEW.channel, NEW.note, NEW.created_at, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.project_id, OLD.document_id, OLD.version_number, OLD.file_id, OLD.source,
      OLD.source_item_id, OLD.source_version, OLD.source_account, OLD.channel, OLD.note, OLD.created_at, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'A version cannot be changed. Add a new version instead.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT (
       (OLD.status = 'received' AND NEW.status IN ('processed', 'failed'))
    OR (OLD.status = 'processed' AND NEW.status IN ('ready', 'failed'))
  ) THEN
    RAISE EXCEPTION 'Status can only move forward.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER document_versions_guard_update BEFORE UPDATE ON "document_versions" FOR EACH ROW EXECUTE FUNCTION document_versions_guard_update();--> statement-breakpoint
CREATE FUNCTION comments_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF OLD.deleted_at IS NOT NULL OR NEW.deleted_at IS NULL THEN
    RAISE EXCEPTION 'A comment cannot be edited. It can be deleted once.' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.project_id, NEW.case_id, NEW.record_id, NEW.parent_comment_id, NEW.body,
      NEW.author_actor_id, NEW.channel, NEW.created_at, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.project_id, OLD.case_id, OLD.record_id, OLD.parent_comment_id, OLD.body,
      OLD.author_actor_id, OLD.channel, OLD.created_at, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'A comment cannot be edited. It can be deleted once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER comments_guard_update BEFORE UPDATE ON "comments" FOR EACH ROW EXECUTE FUNCTION comments_guard_update();
