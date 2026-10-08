-- The Check Actor and actor grants (A; docs/assisted-submission.md, Deciding): one Actor of kind
-- check per Organization, granted `project.assignments.complete` in each Project whose version
-- sets a Check to decide, and a participant of each Case a decide run joins.
CREATE TABLE "actor_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"permission" text NOT NULL,
	"project_id" uuid NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "actor_grants_organization_id_id_unique" UNIQUE("organization_id","id")
);
--> statement-breakpoint
ALTER TABLE "actors" DROP CONSTRAINT "actors_kind_check";--> statement-breakpoint
ALTER TABLE "decisions" ADD COLUMN "check_run_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "actor_grants" ADD CONSTRAINT "actor_grants_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actor_grants" ADD CONSTRAINT "actor_grants_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actor_grants" ADD CONSTRAINT "actor_grants_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actor_grants" ADD CONSTRAINT "actor_grants_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "actor_grants_actor_id_idx" ON "actor_grants" USING btree ("actor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "actors_one_check_per_organization" ON "actors" USING btree ("organization_id") WHERE "actors"."kind" = 'check';--> statement-breakpoint
ALTER TABLE "actors" ADD CONSTRAINT "actors_kind_check" CHECK ("actors"."kind" in ('member', 'external_participant', 'agent', 'automation', 'api_token', 'system', 'check'));--> statement-breakpoint
-- An actor grant binds the Check Actor alone and is append-only but for `revoked_at`, set once, as
-- a Role grant is revoked. Rendered by `pnpm --filter @ofrecord/db render actor_grants`.
ALTER TABLE "actor_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "actor_grants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "actor_grants_select" ON "actor_grants" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "actor_grants_insert" ON "actor_grants" FOR INSERT WITH CHECK (actor_id IN (SELECT id FROM actors WHERE kind = 'check') AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "actor_grants_update" ON "actor_grants" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "actor_grants" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "actor_grants" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (revoked_at) ON "actor_grants" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER actor_grants_frozen_columns BEFORE UPDATE ON "actor_grants" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('revoked_at');--> statement-breakpoint
CREATE FUNCTION actor_grants_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'A grant is revoked once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER actor_grants_guard_update BEFORE UPDATE ON "actor_grants" FOR EACH ROW EXECUTE FUNCTION actor_grants_guard_update();--> statement-breakpoint
CREATE FUNCTION actor_grants_guard_insert() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actors a WHERE a.id = NEW.actor_id AND a.kind = 'check') THEN
    RAISE EXCEPTION 'An actor grant binds the Check Actor alone.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER actor_grants_guard_insert BEFORE INSERT ON "actor_grants" FOR EACH ROW EXECUTE FUNCTION actor_grants_guard_insert();--> statement-breakpoint
-- The visibility functions read the Check Actor's grants beside Role grants
-- (docs/tenancy-and-authorization.md, Permissions and Roles), in the same PL/pgSQL form as 0020;
-- an actor grant names its Project.
CREATE OR REPLACE FUNCTION visible_project_ids() RETURNS uuid[]
  LANGUAGE plpgsql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN ARRAY(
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
      UNION
      SELECT ag.project_id
        FROM actor_grants ag
        JOIN actors a ON a.id = ag.actor_id AND a.kind = 'check'
       WHERE ag.actor_id = app_actor_id() AND ag.revoked_at IS NULL
         AND session_organization_id() IS NOT NULL
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id = session_organization_id()
         AND EXISTS (SELECT 1 FROM actors a WHERE a.id = app_actor_id() AND a.kind = 'system')
  ); END $fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION permitted_project_ids(permission text) RETURNS uuid[]
  LANGUAGE plpgsql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN ARRAY(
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
      SELECT ag.project_id
        FROM actor_grants ag
        JOIN actors a ON a.id = ag.actor_id AND a.kind = 'check'
       WHERE ag.actor_id = app_actor_id() AND ag.revoked_at IS NULL
         AND ag.permission = permitted_project_ids.permission AND session_organization_id() IS NOT NULL
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id = session_organization_id()
         AND EXISTS (SELECT 1 FROM actors a WHERE a.id = app_actor_id() AND a.kind = 'system')
  ); END $fn$;--> statement-breakpoint
-- The Check Actor participates in each Case a run of a Check whose setting in force is `decide`
-- joins, so `own_case_ids()` lets it read the Case it decides on; reading `check_runs` there would
-- recurse through that table's read policy. A `decide` Check sits on a Requirement, so its run has
-- its Case when inserted and the insert is enough. The participant takes the run's id, as every
-- participant takes its row's.
CREATE FUNCTION check_runs_participant() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  INSERT INTO case_participants (id, organization_id, project_id, case_id, actor_id, created_by_actor_id)
  SELECT NEW.id, NEW.organization_id, NEW.project_id, NEW.case_id, a.id, NEW.created_by_actor_id
    FROM actors a
   WHERE a.organization_id = NEW.organization_id AND a.kind = 'check' AND a.disabled_at IS NULL
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER check_runs_participants AFTER INSERT ON "check_runs" FOR EACH ROW
  WHEN (NEW.case_id IS NOT NULL AND NEW.setting_in_force = 'decide') EXECUTE FUNCTION check_runs_participant();--> statement-breakpoint
-- Organizations that already saved a decide Check get their Check Actor, its grants, and its participants.
ALTER TABLE "organizations" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "actors" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "actor_grants" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "process_versions" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "check_runs" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_participants" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
INSERT INTO "actors" (id, organization_id, kind, display_name, created_by_actor_id)
SELECT encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3) FROM 1 FOR 6), 52, 1), 53, 1), 'hex')::uuid, o.id, 'check', 'Automated check', o.system_actor_id
  FROM "organizations" o WHERE o.id IN (SELECT d.organization_id FROM (SELECT DISTINCT v.organization_id, v.project_id
  FROM "process_versions" v, jsonb_array_elements(v.definition->'requirements') r,
       jsonb_array_elements(COALESCE(r->'checks', '[]'::jsonb)) c
 WHERE c->>'setting' = 'decide') d)
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "actor_grants" (id, organization_id, actor_id, permission, project_id, created_by_actor_id)
SELECT encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid()) PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3) FROM 1 FOR 6), 52, 1), 53, 1), 'hex')::uuid, a.organization_id, a.id, 'project.assignments.complete', d.project_id, a.created_by_actor_id
  FROM "actors" a JOIN (SELECT DISTINCT v.organization_id, v.project_id
  FROM "process_versions" v, jsonb_array_elements(v.definition->'requirements') r,
       jsonb_array_elements(COALESCE(r->'checks', '[]'::jsonb)) c
 WHERE c->>'setting' = 'decide') d ON d.organization_id = a.organization_id
 WHERE a.kind = 'check' AND NOT EXISTS (SELECT 1 FROM "actor_grants" g WHERE g.actor_id = a.id AND g.project_id = d.project_id);--> statement-breakpoint
INSERT INTO "case_participants" (id, organization_id, project_id, case_id, actor_id, created_by_actor_id)
SELECT r.id, r.organization_id, r.project_id, r.case_id, a.id, r.created_by_actor_id
  FROM "check_runs" r JOIN "actors" a ON a.organization_id = r.organization_id AND a.kind = 'check' AND a.disabled_at IS NULL
 WHERE r.case_id IS NOT NULL AND r.setting_in_force = 'decide'
ON CONFLICT DO NOTHING;--> statement-breakpoint
SET CONSTRAINTS "actors_created_by_actor_id_fk" IMMEDIATE;--> statement-breakpoint
SET CONSTRAINTS "actors_created_by_actor_id_fk" DEFERRED;--> statement-breakpoint
ALTER TABLE "organizations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "actors" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "actor_grants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "process_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "check_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_participants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" FORCE ROW LEVEL SECURITY;
