-- The case brief (wave 6, slice E; ADR 0018, section 4; docs/data-model.md, wave 6): each its
-- owner's alone, append-only. Rendered policies below by `pnpm --filter @ofrecord/db render case_briefs`.
CREATE TABLE "case_briefs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"owner_actor_id" uuid NOT NULL,
	"outline_id" text,
	"meeting_id" uuid,
	"trigger" text NOT NULL,
	"draft_id" uuid,
	"follow_up_draft_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"basis" jsonb NOT NULL,
	"basis_hash" text NOT NULL,
	"coverage" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"read_outside_text" boolean DEFAULT false NOT NULL,
	"dropped_lines" integer DEFAULT 0 NOT NULL,
	"adapter" text NOT NULL,
	"model_name" text NOT NULL,
	"model_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "case_briefs_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "case_briefs_trigger_check" CHECK ("case_briefs"."trigger" in ('person', 'transcript')),
	CONSTRAINT "case_briefs_owner_check" CHECK ("case_briefs"."owner_actor_id" = "case_briefs"."created_by_actor_id")
);
--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_draft_id_fk" FOREIGN KEY ("organization_id","draft_id") REFERENCES "public"."drafts"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_meeting_id_fk" FOREIGN KEY ("organization_id","meeting_id") REFERENCES "public"."meetings"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_briefs" ADD CONSTRAINT "case_briefs_owner_actor_id_fk" FOREIGN KEY ("organization_id","owner_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "case_briefs_owner_case_idx" ON "case_briefs" USING btree ("organization_id","owner_actor_id","case_id","created_at");--> statement-breakpoint
CREATE INDEX "case_briefs_draft_id_idx" ON "case_briefs" USING btree ("draft_id");--> statement-breakpoint
CREATE INDEX "case_briefs_meeting_id_idx" ON "case_briefs" USING btree ("meeting_id");--> statement-breakpoint
ALTER TABLE "case_briefs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_briefs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "case_briefs_select" ON "case_briefs" FOR SELECT USING (owner_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "case_briefs_insert" ON "case_briefs" FOR INSERT WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND created_by_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
GRANT SELECT, INSERT ON "case_briefs" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "case_briefs" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER case_briefs_owner_scope BEFORE INSERT OR UPDATE ON "case_briefs" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
