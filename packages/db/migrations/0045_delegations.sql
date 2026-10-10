-- Delegations (C6; docs/case-model.md, Authority; docs/data-model.md): in one Project a Member lets
-- another decide Requirements of some kinds on their behalf for a period of at most five years.
-- Read across the Project, made by the delegator or by whoever manages the Project's assignments for
-- someone else, revoked by either, insert-only but for revoked_at, set once from null, never before
-- the row was made, and never restored. Rendered by `pnpm --filter @ofrecord/db render delegations`.
CREATE TABLE "delegations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"from_actor_id" uuid NOT NULL,
	"to_actor_id" uuid NOT NULL,
	"requirement_kinds" text[] NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "delegations_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "delegations_requirement_kinds_check" CHECK (cardinality("delegations"."requirement_kinds") > 0 and "delegations"."requirement_kinds" <@ array['review', 'approval', 'submission']::text[]),
	CONSTRAINT "delegations_period_check" CHECK ("delegations"."ends_at" > "delegations"."starts_at" and "delegations"."ends_at" <= "delegations"."starts_at" + interval '5 years'),
	CONSTRAINT "delegations_actors_check" CHECK ("delegations"."from_actor_id" <> "delegations"."to_actor_id")
);
--> statement-breakpoint
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_from_actor_id_fk" FOREIGN KEY ("organization_id","from_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delegations" ADD CONSTRAINT "delegations_to_actor_id_fk" FOREIGN KEY ("organization_id","to_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delegations_project_id_idx" ON "delegations" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "delegations_to_actor_id_project_id_idx" ON "delegations" USING btree ("to_actor_id","project_id");--> statement-breakpoint
ALTER TABLE "delegations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "delegations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "delegations_select" ON "delegations" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "delegations_insert" ON "delegations" FOR INSERT WITH CHECK ((from_actor_id = (SELECT app_actor_id()) OR (project_id = ANY((SELECT permitted_project_ids('project.assignments.manage'))::uuid[]) AND to_actor_id <> (SELECT app_actor_id()))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "delegations_update" ON "delegations" FOR UPDATE USING ((from_actor_id = (SELECT app_actor_id()) OR project_id = ANY((SELECT permitted_project_ids('project.assignments.manage'))::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK ((from_actor_id = (SELECT app_actor_id()) OR project_id = ANY((SELECT permitted_project_ids('project.assignments.manage'))::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
REVOKE UPDATE ON "delegations" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "delegations" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (revoked_at) ON "delegations" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER delegations_frozen_columns BEFORE UPDATE ON "delegations" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('revoked_at');--> statement-breakpoint
CREATE FUNCTION delegations_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_at < OLD.created_at THEN
    RAISE EXCEPTION 'A delegation is revoked once.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
CREATE TRIGGER delegations_guard_update BEFORE UPDATE ON "delegations" FOR EACH ROW EXECUTE FUNCTION delegations_guard_update();
