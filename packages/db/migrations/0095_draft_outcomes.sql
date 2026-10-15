CREATE TABLE "draft_outcomes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"drafted_via" text NOT NULL,
	"drafted_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "draft_outcomes_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "draft_outcomes_draft_id_unique" UNIQUE("draft_id"),
	CONSTRAINT "draft_outcomes_outcome_check" CHECK ("draft_outcomes"."outcome" in ('sent_as_is', 'sent_edited', 'discarded')),
	CONSTRAINT "draft_outcomes_resolved_check" CHECK ("draft_outcomes"."resolved_at" >= "draft_outcomes"."drafted_at")
);
--> statement-breakpoint
ALTER TABLE "draft_outcomes" ADD CONSTRAINT "draft_outcomes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_outcomes" ADD CONSTRAINT "draft_outcomes_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_outcomes" ADD CONSTRAINT "draft_outcomes_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_outcomes" ADD CONSTRAINT "draft_outcomes_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_outcomes" ADD CONSTRAINT "draft_outcomes_draft_id_fk" FOREIGN KEY ("organization_id","draft_id") REFERENCES "public"."drafts"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "draft_outcomes_case_id_resolved_at_idx" ON "draft_outcomes" USING btree ("case_id","resolved_at");--> statement-breakpoint
-- Rendered by `pnpm --filter @ofrecord/db render draft_outcomes`.
ALTER TABLE "draft_outcomes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "draft_outcomes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "draft_outcomes_select" ON "draft_outcomes" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "draft_outcomes_insert" ON "draft_outcomes" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND draft_id IN (SELECT id FROM drafts WHERE owner_actor_id = (SELECT app_actor_id()) AND status IN ('sent', 'discarded')) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "draft_outcomes" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "draft_outcomes" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER draft_outcomes_owner_scope BEFORE INSERT OR UPDATE ON "draft_outcomes" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
-- Every Draft about a Case already sent or discarded gets its outcome, as its owner resolved it. Its
-- resolution was dated by the service's clock then, so it is held no earlier than its drafting.
ALTER TABLE "drafts" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "draft_outcomes" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "draft_outcomes" DISABLE TRIGGER draft_outcomes_owner_scope;--> statement-breakpoint
INSERT INTO "draft_outcomes" (id, organization_id, project_id, case_id, draft_id, outcome, drafted_via, drafted_at, resolved_at, created_at, created_by_actor_id)
SELECT gen_random_uuid(), d.organization_id, d.project_id, d.case_id, d.id,
       CASE WHEN d.status = 'discarded' THEN 'discarded' WHEN d.amended_input IS NULL THEN 'sent_as_is' ELSE 'sent_edited' END,
       d.drafted_via, d.created_at, GREATEST(d.resolved_at, d.created_at), d.resolved_at, d.resolved_by_actor_id
  FROM "drafts" d
 WHERE d.case_id IS NOT NULL AND d.status IN ('sent', 'discarded');--> statement-breakpoint
ALTER TABLE "draft_outcomes" ENABLE TRIGGER draft_outcomes_owner_scope;--> statement-breakpoint
ALTER TABLE "draft_outcomes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "drafts" FORCE ROW LEVEL SECURITY;
