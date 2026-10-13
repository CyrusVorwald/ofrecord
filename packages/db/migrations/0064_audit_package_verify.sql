-- Wave 4, parity fix A1 (docs/security.md, Verifying a package): an outside anchor for the package
-- hash. Before any Actor is bound, a request that sets app.audit_package_hash reads the ready
-- packages with that hash, the Cases they name, and those Cases' rows; `verify-audit-package`
-- answers only whether one matches, the case numbers, and when each was generated.
-- Rendered by `pnpm --filter @ofrecord/db render cases audit_packages audit_package_cases`.
DROP POLICY "cases_select" ON "cases";--> statement-breakpoint
DROP POLICY "audit_packages_select" ON "audit_packages";--> statement-breakpoint
DROP POLICY "audit_package_cases_select" ON "audit_package_cases";--> statement-breakpoint
CREATE POLICY "cases_select" ON "cases" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((created_by_actor_id = (SELECT app_actor_id()) OR id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR ((SELECT app_actor_id()) IS NULL AND NULLIF(current_setting('app.audit_package_hash', true), '') IS NOT NULL AND (id IN (SELECT case_id FROM audit_packages) OR id IN (SELECT case_id FROM audit_package_cases))));--> statement-breakpoint
CREATE POLICY "audit_packages_select" ON "audit_packages" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (created_by_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (((SELECT app_actor_id()) IS NULL AND package_hash = NULLIF(current_setting('app.audit_package_hash', true), '')) AND status = 'ready'));--> statement-breakpoint
CREATE POLICY "audit_package_cases_select" ON "audit_package_cases" FOR SELECT USING (audit_package_id IN (SELECT id FROM audit_packages) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])) OR ((SELECT app_actor_id()) IS NULL AND NULLIF(current_setting('app.audit_package_hash', true), '') IS NOT NULL AND audit_package_id IN (SELECT id FROM audit_packages)));--> statement-breakpoint
CREATE INDEX "audit_packages_package_hash_idx" ON "audit_packages" USING btree ("package_hash");
