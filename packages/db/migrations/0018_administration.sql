-- Organization administration (work package 15): grants revoked once and one in force per Member, Role, and Project, and projects renamed and archived.
-- A grant is revoked by setting revoked_at once, from null, and is never restored: a later grant is a new row.
DROP INDEX "role_grants_member_id_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "role_grants_member_id_role_id_project_id_unique" ON "role_grants" USING btree ("member_id","role_id","project_id") NULLS NOT DISTINCT WHERE "role_grants"."revoked_at" is null;--> statement-breakpoint
CREATE POLICY "role_grants_update" ON "role_grants" FOR UPDATE USING (organization_id = session_organization_id()) WITH CHECK (organization_id = session_organization_id());--> statement-breakpoint
REVOKE UPDATE ON "role_grants" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "role_grants" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (revoked_at) ON "role_grants" TO ofrecord_app;--> statement-breakpoint
CREATE FUNCTION role_grants_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'A grant is revoked once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER role_grants_guard_update BEFORE UPDATE ON "role_grants" FOR EACH ROW EXECUTE FUNCTION role_grants_guard_update();--> statement-breakpoint

-- A project is renamed and archived; its slug, which addresses it, stays.
REVOKE UPDATE ON "projects" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "projects" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (next_case_number, name, archived_at) ON "projects" TO ofrecord_app;
