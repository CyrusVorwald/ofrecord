-- External Participants (2; docs/data-model.md, Tenancy and actors; docs/tenancy-and-authorization.md,
-- Actors): one row per participant, its Actor of kind external_participant carrying the display name,
-- its Record one of the Organization's built-in Party Object. Inserted once and never changed;
-- disabling sets actors.disabled_at, the one column of actors the application now updates, and only an
-- External Participant's. A session bound to a participant's own Actor binds no home Organization, so
-- it reads the Organization row and the Actors' names and nothing else; the participant acts through
-- the Organization's System session, which pending_uploads and check_runs now admit as their writer.
-- A participant's notice where the deployment sends them no links is dropped as external_off.
-- Policies rendered by `pnpm --filter @ofrecord/db render external_participants actors pending_uploads check_runs`.
CREATE TABLE "external_participants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"email" text NOT NULL,
	"party_record_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "external_participants_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "external_participants_actor_id_unique" UNIQUE("actor_id")
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_drop_reason_check";--> statement-breakpoint
ALTER TABLE "external_participants" ADD CONSTRAINT "external_participants_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_participants" ADD CONSTRAINT "external_participants_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_participants" ADD CONSTRAINT "external_participants_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_participants" ADD CONSTRAINT "external_participants_party_record_id_fk" FOREIGN KEY ("organization_id","party_record_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "external_participants_organization_id_email_unique" ON "external_participants" USING btree ("organization_id",lower("email"));--> statement-breakpoint
CREATE INDEX "external_participants_party_record_id_idx" ON "external_participants" USING btree ("party_record_id");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_drop_reason_check" CHECK ("notifications"."drop_reason" in ('closed', 'not_eligible', 'no_email', 'case_ended', 'comment_deleted', 'not_mentioned', 'read', 'preference', 'digested', 'external_off'));--> statement-breakpoint
ALTER TABLE "external_participants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "external_participants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "external_participants_select" ON "external_participants" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "external_participants_insert" ON "external_participants" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
GRANT SELECT, INSERT ON "external_participants" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "external_participants" FROM ofrecord_app;--> statement-breakpoint
CREATE FUNCTION external_participants_guard_insert() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actors a WHERE a.id = NEW.actor_id AND a.organization_id = NEW.organization_id
                    AND a.kind = 'external_participant') THEN
    RAISE EXCEPTION 'An external participant is an actor of kind external_participant.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM records r JOIN objects o ON o.id = r.object_id
                  WHERE r.id = NEW.party_record_id AND r.organization_id = NEW.organization_id
                    AND o.slug = 'party' AND o.is_builtin AND o.project_id IS NULL) THEN
    RAISE EXCEPTION 'An external participant is invited for a record of the party object.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER external_participants_guard_insert BEFORE INSERT ON "external_participants" FOR EACH ROW EXECUTE FUNCTION external_participants_guard_insert();--> statement-breakpoint
CREATE POLICY "actors_update" ON "actors" FOR UPDATE USING (kind = 'external_participant' AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (kind = 'external_participant' AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "actors" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "actors" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (disabled_at) ON "actors" TO ofrecord_app;--> statement-breakpoint
DROP POLICY "pending_uploads_select" ON "pending_uploads";--> statement-breakpoint
DROP POLICY "pending_uploads_insert" ON "pending_uploads";--> statement-breakpoint
DROP POLICY "pending_uploads_update" ON "pending_uploads";--> statement-breakpoint
CREATE POLICY "pending_uploads_select" ON "pending_uploads" FOR SELECT USING ((organization_id = (SELECT session_organization_id()) AND created_by_actor_id = (SELECT app_actor_id())) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_is_worker()) AND expires_at < now()));--> statement-breakpoint
CREATE POLICY "pending_uploads_insert" ON "pending_uploads" FOR INSERT WITH CHECK (((organization_id = (SELECT session_organization_id()) AND created_by_actor_id = (SELECT app_actor_id())) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())))) AND (project_id IS NULL OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "pending_uploads_update" ON "pending_uploads" FOR UPDATE USING ((organization_id = (SELECT session_organization_id()) AND created_by_actor_id = (SELECT app_actor_id())) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())))) WITH CHECK ((organization_id = (SELECT session_organization_id()) AND created_by_actor_id = (SELECT app_actor_id())) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id()))));--> statement-breakpoint
DROP POLICY "check_runs_insert" ON "check_runs";--> statement-breakpoint
CREATE POLICY "check_runs_insert" ON "check_runs" FOR INSERT WITH CHECK ((created_by_actor_id = (SELECT app_actor_id()) OR ((SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id())) AND (organization_id = (SELECT session_organization_id())))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
-- A participant's own Actor binds no home Organization (docs/tenancy-and-authorization.md, Row-level
-- security): every policy but those of organizations and actors keys on this function, so a session
-- bound to one reads and writes nothing. The same PL/pgSQL form as 0020.
CREATE OR REPLACE FUNCTION session_organization_id() RETURNS uuid
  LANGUAGE plpgsql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN (
    SELECT a.organization_id
      FROM actors a
     WHERE a.id = app_actor_id()
       AND a.organization_id = app_organization_id()
       AND a.disabled_at IS NULL
       AND a.kind <> 'external_participant'
  ); END $fn$;
