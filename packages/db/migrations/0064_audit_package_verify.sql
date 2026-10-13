-- Wave 4, parity fix A1 (docs/security.md, Verifying a package): an outside anchor for the package
-- hash. Before any Actor is bound, a request that sets app.audit_package_hash reads the ready
-- packages with that hash alone; `verify-audit-package` answers only whether one matches, the case
-- numbers the package carries, and when each was generated.
-- Rendered by `pnpm --filter @ofrecord/db render audit_packages`.
DROP POLICY "audit_packages_select" ON "audit_packages";--> statement-breakpoint
CREATE POLICY "audit_packages_select" ON "audit_packages" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (created_by_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (((SELECT app_actor_id()) IS NULL AND package_hash = NULLIF(current_setting('app.audit_package_hash', true), '')) AND status = 'ready'));--> statement-breakpoint
CREATE INDEX "audit_packages_package_hash_idx" ON "audit_packages" USING btree ("package_hash");
