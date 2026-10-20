-- Query runs: a reading that left the screen, kept to be replayed (wave 6, slice V2;
-- docs/data-model.md, Insights). Rendered policies below by `pnpm --filter @ofrecord/db render query_runs`.
CREATE TABLE "query_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"why" text NOT NULL,
	"spec" jsonb NOT NULL,
	"spec_hash" text NOT NULL,
	"as_of" timestamp with time zone NOT NULL,
	"basis" jsonb NOT NULL,
	"permission" jsonb,
	"row_ids" uuid[] NOT NULL,
	"result" jsonb NOT NULL,
	"result_hash" text NOT NULL,
	"code_version" text NOT NULL,
	"replays_run_id" uuid,
	"computed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "query_runs_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "query_runs_why_check" CHECK ("query_runs"."why" in ('kept', 'copied', 'exported', 'cited', 'agent'))
);
--> statement-breakpoint
ALTER TABLE "query_runs" ADD CONSTRAINT "query_runs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_runs" ADD CONSTRAINT "query_runs_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_runs" ADD CONSTRAINT "query_runs_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_runs" ADD CONSTRAINT "query_runs_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_runs" ADD CONSTRAINT "query_runs_replays_run_id_fk" FOREIGN KEY ("organization_id","replays_run_id") REFERENCES "public"."query_runs"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "query_runs_project_id_actor_id_idx" ON "query_runs" USING btree ("project_id","actor_id");--> statement-breakpoint
CREATE INDEX "query_runs_replays_run_id_idx" ON "query_runs" USING btree ("replays_run_id");--> statement-breakpoint
ALTER TABLE "query_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "query_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "query_runs_select" ON "query_runs" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "query_runs_insert" ON "query_runs" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "query_runs" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "query_runs" FROM ofrecord_app;--> statement-breakpoint
