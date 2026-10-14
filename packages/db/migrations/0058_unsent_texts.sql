-- Unsent comments and reasons (wave 4; docs/data-model.md, Collaboration; docs/security.md, Data
-- handling): what a person typed and has not sent, one row per person, case or Record, and place, read,
-- written, and deleted by that person alone, the System Actor included; the worker reads and deletes
-- a row 30 days after it last changed. Outside the record: no history, no event, no Audit package.
-- Policies rendered by `pnpm --filter @ofrecord/db render unsent_texts`.
CREATE TABLE "unsent_texts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"project_id" uuid,
	"case_id" uuid,
	"record_id" uuid,
	"place" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "unsent_texts_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "unsent_texts_place_unique" UNIQUE NULLS NOT DISTINCT("organization_id","actor_id","case_id","record_id","place"),
	CONSTRAINT "unsent_texts_subject_check" CHECK (("unsent_texts"."case_id" is null) <> ("unsent_texts"."record_id" is null)),
	CONSTRAINT "unsent_texts_place_check" CHECK ("unsent_texts"."place" ~ '^(comment|reply:[0-9a-f-]{36}|reason:[A-Za-z0-9_-]{1,100}|asks:[A-Za-z0-9_-]{1,100})$'),
	CONSTRAINT "unsent_texts_body_check" CHECK (length("unsent_texts"."body") between 1 and 20000)
);
--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_record_id_fk" FOREIGN KEY ("organization_id","record_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsent_texts" ADD CONSTRAINT "unsent_texts_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "unsent_texts_updated_at_idx" ON "unsent_texts" USING btree ("updated_at");--> statement-breakpoint
ALTER TABLE "unsent_texts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "unsent_texts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "unsent_texts_select" ON "unsent_texts" FOR SELECT USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_is_worker()) AND updated_at < now() - interval '30 days'));--> statement-breakpoint
CREATE POLICY "unsent_texts_insert" ON "unsent_texts" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND (case_id IS NULL OR case_id IN (SELECT id FROM cases)) AND (record_id IS NULL OR record_id IN (SELECT id FROM records)) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "unsent_texts_update" ON "unsent_texts" FOR UPDATE USING (actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (actor_id = (SELECT app_actor_id()) AND (case_id IS NULL OR case_id IN (SELECT id FROM cases)) AND (record_id IS NULL OR record_id IN (SELECT id FROM records)) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "unsent_texts_delete" ON "unsent_texts" FOR DELETE USING ((actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) OR ((SELECT app_is_worker()) AND updated_at < now() - interval '30 days'));--> statement-breakpoint
REVOKE UPDATE ON "unsent_texts" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "unsent_texts" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (body) ON "unsent_texts" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER unsent_texts_owner_scope BEFORE INSERT OR UPDATE ON "unsent_texts" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'record_id', 'records', 'record');--> statement-breakpoint
CREATE TRIGGER unsent_texts_set_updated_at BEFORE UPDATE ON "unsent_texts" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
