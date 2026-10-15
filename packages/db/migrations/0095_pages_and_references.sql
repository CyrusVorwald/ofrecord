-- Pages, their revisions, and typed references (ADR 0016, sections 2, 4, 5; docs/data-model.md,
-- The workspace and meetings). Rendered policies below by
-- `pnpm --filter @ofrecord/db render pages page_revisions text_references`.
CREATE TABLE "page_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"base_revision_id" uuid,
	"restored_from_revision_id" uuid,
	"content" jsonb NOT NULL,
	"text_hash" text NOT NULL,
	"previous_hash" text NOT NULL,
	"hash" text NOT NULL,
	"spans" jsonb NOT NULL,
	"draft_id" uuid,
	"channel" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "page_revisions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "page_revisions_page_id_number_unique" UNIQUE("page_id","number"),
	CONSTRAINT "page_revisions_number_check" CHECK ("page_revisions"."number" > 0),
	CONSTRAINT "page_revisions_text_hash_check" CHECK ("page_revisions"."text_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "page_revisions_hash_check" CHECK ("page_revisions"."hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "page_revisions_previous_hash_check" CHECK ("page_revisions"."previous_hash" = '' or "page_revisions"."previous_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "page_revisions_first_check" CHECK (("page_revisions"."number" = 1) = ("page_revisions"."previous_hash" = ''))
);
--> statement-breakpoint
CREATE TABLE "pages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"outline_id" text,
	"meeting_id" uuid,
	"head_revision_id" uuid,
	"writer_actor_id" uuid,
	"writer_until" timestamp with time zone,
	"ready_to_freeze_at" timestamp with time zone,
	"document_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "pages_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "pages_kind_check" CHECK ("pages"."kind" in ('minutes', 'determination', 'memo', 'analysis')),
	CONSTRAINT "pages_title_check" CHECK (length("pages"."title") between 1 and 200),
	CONSTRAINT "pages_writer_check" CHECK (("pages"."writer_actor_id" is null) = ("pages"."writer_until" is null))
);
--> statement-breakpoint
CREATE TABLE "text_references" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"case_id" uuid,
	"record_id" uuid,
	"source_kind" text NOT NULL,
	"source_id" uuid NOT NULL,
	"block_id" text,
	"source_start" integer NOT NULL,
	"source_end" integer NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"target_version" integer,
	"target_block_id" text,
	"target_start" integer,
	"target_end" integer,
	"quote_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "text_references_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "text_references_source_kind_check" CHECK ("text_references"."source_kind" in ('page_revision', 'comment_version', 'case_history', 'draft')),
	CONSTRAINT "text_references_target_kind_check" CHECK ("text_references"."target_kind" in ('policy_version', 'document_version', 'decision', 'case_requirement', 'transcript_segment', 'page_block')),
	CONSTRAINT "text_references_subject_check" CHECK (("text_references"."case_id" is not null) <> ("text_references"."record_id" is not null)),
	CONSTRAINT "text_references_source_span_check" CHECK ("text_references"."source_start" >= 0 and "text_references"."source_end" >= "text_references"."source_start"),
	CONSTRAINT "text_references_target_span_check" CHECK (("text_references"."target_start" is null) = ("text_references"."target_end" is null) and ("text_references"."target_start" is null or ("text_references"."target_start" >= 0 and "text_references"."target_end" > "text_references"."target_start"))),
	CONSTRAINT "text_references_quote_check" CHECK ("text_references"."quote_hash" is null or "text_references"."quote_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "text_references_block_check" CHECK (("text_references"."target_kind" = 'page_block') = ("text_references"."target_block_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_page_id_fk" FOREIGN KEY ("organization_id","page_id") REFERENCES "public"."pages"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_base_revision_id_fk" FOREIGN KEY ("organization_id","base_revision_id") REFERENCES "public"."page_revisions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_restored_from_revision_id_fk" FOREIGN KEY ("organization_id","restored_from_revision_id") REFERENCES "public"."page_revisions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_draft_id_fk" FOREIGN KEY ("organization_id","draft_id") REFERENCES "public"."drafts"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_head_revision_id_fk" FOREIGN KEY ("organization_id","head_revision_id") REFERENCES "public"."page_revisions"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_document_id_fk" FOREIGN KEY ("organization_id","document_id") REFERENCES "public"."documents"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_writer_actor_id_fk" FOREIGN KEY ("organization_id","writer_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "text_references" ADD CONSTRAINT "text_references_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "text_references" ADD CONSTRAINT "text_references_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "text_references" ADD CONSTRAINT "text_references_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "text_references" ADD CONSTRAINT "text_references_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "text_references" ADD CONSTRAINT "text_references_record_id_fk" FOREIGN KEY ("organization_id","record_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pages_case_id_idx" ON "pages" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "text_references_target_kind_target_id_idx" ON "text_references" USING btree ("target_kind","target_id");--> statement-breakpoint
CREATE INDEX "text_references_source_kind_source_id_idx" ON "text_references" USING btree ("source_kind","source_id");--> statement-breakpoint
CREATE INDEX "text_references_case_id_idx" ON "text_references" USING btree ("case_id");
--> statement-breakpoint
ALTER TABLE "pages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "pages" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "pages_select" ON "pages" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "pages_insert" ON "pages" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "pages_update" ON "pages" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "pages" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "pages" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (title, head_revision_id, writer_actor_id, writer_until, ready_to_freeze_at, document_id, archived_at) ON "pages" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER pages_owner_scope BEFORE INSERT OR UPDATE ON "pages" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER pages_frozen_columns BEFORE UPDATE ON "pages" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('title', 'head_revision_id', 'writer_actor_id', 'writer_until', 'ready_to_freeze_at', 'document_id', 'archived_at');--> statement-breakpoint
CREATE TRIGGER pages_set_updated_at BEFORE UPDATE ON "pages" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "page_revisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "page_revisions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "page_revisions_select" ON "page_revisions" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "page_revisions_insert" ON "page_revisions" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND page_id IN (SELECT id FROM pages) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "page_revisions" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "page_revisions" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER page_revisions_owner_scope BEFORE INSERT OR UPDATE ON "page_revisions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('page_id', 'pages', 'page');--> statement-breakpoint
ALTER TABLE "text_references" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "text_references" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "text_references_select" ON "text_references" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[]) OR record_id IN (SELECT id FROM records)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "text_references_insert" ON "text_references" FOR INSERT WITH CHECK (created_by_actor_id = (SELECT app_actor_id()) AND ((project_id IS NULL AND organization_id = (SELECT session_organization_id())) OR project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "text_references" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "text_references" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER text_references_owner_scope BEFORE INSERT OR UPDATE ON "text_references" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case', 'record_id', 'records', 'record');--> statement-breakpoint
-- A frozen page's Document is read with its page (ADR 0016, section 5).
DROP POLICY "documents_select" ON "documents";--> statement-breakpoint
CREATE POLICY "documents_select" ON "documents" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT document_id FROM evidence WHERE document_id IS NOT NULL) OR id IN (SELECT document_id FROM pages WHERE document_id IS NOT NULL)) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));
