-- Context items, their ties to Cases, the view over the Case's context, and references to a
-- context item (wave 6, slice K1; docs/data-model.md, Context). Rendered policies below by
-- `pnpm --filter @ofrecord/db render context_items context_links`.
CREATE TABLE "context_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"url" text,
	"title" text NOT NULL,
	"excerpt" text,
	"body" text,
	"content_hash" text NOT NULL,
	"author_actor_id" uuid,
	"author_name" text NOT NULL,
	"author_address" text,
	"author_party_id" uuid,
	"occurred_at" timestamp with time zone NOT NULL,
	"outside" boolean NOT NULL,
	"visibility" text DEFAULT 'case' NOT NULL,
	"connector" text NOT NULL,
	"source_account" text,
	"fetched_at" timestamp with time zone NOT NULL,
	"gone_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "context_items_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "context_items_project_id_source_external_id_unique" UNIQUE("project_id","source","external_id"),
	CONSTRAINT "context_items_source_check" CHECK ("context_items"."source" in ('teams', 'outlook', 'slack', 'sharepoint', 'onedrive', 'google_drive', 'box', 'docusign', 'servicenow', 'upload', 'ofrecord', 'local')),
	CONSTRAINT "context_items_kind_check" CHECK ("context_items"."kind" in ('meeting', 'mail_thread', 'chat_thread', 'document', 'request')),
	CONSTRAINT "context_items_visibility_check" CHECK ("context_items"."visibility" in ('case', 'title_only')),
	CONSTRAINT "context_items_external_id_length_check" CHECK (length("context_items"."external_id") between 1 and 500),
	CONSTRAINT "context_items_url_check" CHECK ("context_items"."url" is null or ("context_items"."url" like 'https://%' and length("context_items"."url") <= 2000)),
	CONSTRAINT "context_items_title_length_check" CHECK (length("context_items"."title") between 1 and 300),
	CONSTRAINT "context_items_excerpt_length_check" CHECK ("context_items"."excerpt" is null or length("context_items"."excerpt") <= 280),
	CONSTRAINT "context_items_body_length_check" CHECK ("context_items"."body" is null or length("context_items"."body") <= 100000),
	CONSTRAINT "context_items_author_name_length_check" CHECK (length("context_items"."author_name") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "context_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"context_item_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"linked_by" text NOT NULL,
	"rule" text,
	"linked_by_actor_id" uuid NOT NULL,
	"linked_at" timestamp with time zone NOT NULL,
	"confirmed_at" timestamp with time zone,
	"unlinked_at" timestamp with time zone,
	"unlinked_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "context_links_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "context_links_context_item_id_case_id_unique" UNIQUE("context_item_id","case_id"),
	CONSTRAINT "context_links_linked_by_check" CHECK ("context_links"."linked_by" in ('person', 'rule', 'suggestion')),
	CONSTRAINT "context_links_rule_check" CHECK (("context_links"."linked_by" = 'person') or "context_links"."rule" is not null),
	CONSTRAINT "context_links_rule_length_check" CHECK ("context_links"."rule" is null or length("context_links"."rule") between 1 and 200),
	CONSTRAINT "context_links_unlinked_check" CHECK (("context_links"."unlinked_at" is null) = ("context_links"."unlinked_by_actor_id" is null))
);
--> statement-breakpoint
ALTER TABLE "text_references" DROP CONSTRAINT "text_references_target_kind_check";--> statement-breakpoint
ALTER TABLE "context_items" ADD CONSTRAINT "context_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_items" ADD CONSTRAINT "context_items_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_items" ADD CONSTRAINT "context_items_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_items" ADD CONSTRAINT "context_items_author_actor_id_fk" FOREIGN KEY ("organization_id","author_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_items" ADD CONSTRAINT "context_items_author_party_id_fk" FOREIGN KEY ("organization_id","author_party_id") REFERENCES "public"."records"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_links" ADD CONSTRAINT "context_links_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_links" ADD CONSTRAINT "context_links_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_links" ADD CONSTRAINT "context_links_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_links" ADD CONSTRAINT "context_links_context_item_id_fk" FOREIGN KEY ("organization_id","context_item_id") REFERENCES "public"."context_items"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_links" ADD CONSTRAINT "context_links_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_links" ADD CONSTRAINT "context_links_linked_by_actor_id_fk" FOREIGN KEY ("organization_id","linked_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_links" ADD CONSTRAINT "context_links_unlinked_by_actor_id_fk" FOREIGN KEY ("organization_id","unlinked_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "context_links_case_id_idx" ON "context_links" USING btree ("case_id");--> statement-breakpoint
ALTER TABLE "text_references" ADD CONSTRAINT "text_references_target_kind_check" CHECK ("text_references"."target_kind" in ('policy_version', 'document_version', 'decision', 'case_requirement', 'transcript_segment', 'page_block', 'record', 'case', 'evidence', 'comment', 'case_history', 'context_item'));
ALTER TABLE "context_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "context_items" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "context_items_select" ON "context_items" FOR SELECT USING ((created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT cl.context_item_id FROM context_links cl WHERE cl.unlinked_at IS NULL AND cl.case_id IN (SELECT id FROM cases))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "context_items_insert" ON "context_items" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "context_items_update" ON "context_items" FOR UPDATE USING ((created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT cl.context_item_id FROM context_links cl WHERE cl.unlinked_at IS NULL AND cl.case_id IN (SELECT id FROM cases))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "context_items" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "context_items" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (url, title, excerpt, body, content_hash, occurred_at, visibility, source_account, fetched_at, gone_at) ON "context_items" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER context_items_frozen_columns BEFORE UPDATE ON "context_items" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('url', 'title', 'excerpt', 'body', 'content_hash', 'occurred_at', 'visibility', 'source_account', 'fetched_at', 'gone_at');--> statement-breakpoint
CREATE TRIGGER context_items_set_updated_at BEFORE UPDATE ON "context_items" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "context_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "context_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "context_links_select" ON "context_links" FOR SELECT USING (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "context_links_insert" ON "context_links" FOR INSERT WITH CHECK (case_id IN (SELECT id FROM cases) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "context_links_update" ON "context_links" FOR UPDATE USING (case_id IN (SELECT id FROM cases) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "context_links" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "context_links" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (linked_by, rule, linked_by_actor_id, linked_at, confirmed_at, unlinked_at, unlinked_by_actor_id) ON "context_links" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER context_links_owner_scope BEFORE INSERT OR UPDATE ON "context_links" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER context_links_frozen_columns BEFORE UPDATE ON "context_links" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('linked_by', 'rule', 'linked_by_actor_id', 'linked_at', 'confirmed_at', 'unlinked_at', 'unlinked_by_actor_id');--> statement-breakpoint
CREATE TRIGGER context_links_set_updated_at BEFORE UPDATE ON "context_links" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
-- The Case's context in one shape (ADR 0016, section 1; docs/data-model.md, Context): a connector's
-- items through their ties, a Meeting through `meeting_cases`, and Evidence whose Version came from
-- a document source, each read under its own table's row policies (`security_invoker`). Nothing is
-- copied; a Version OfRecord made itself (an upload, a frozen page, added notes or transcript, a
-- platform's summary) is not connected context. Under `title_only`, an item's excerpt is its linker's alone. A tie to a Case the session
-- cannot read is left out, as is Evidence a newer item superseded.
CREATE VIEW "case_context" WITH (security_invoker = true, security_barrier = true) AS
SELECT ci.id, 'context_item'::text AS origin, ci.organization_id, ci.project_id, cl.case_id,
       ci.source, ci.kind, ci.external_id, ci.url, ci.title,
       CASE WHEN ci.visibility = 'title_only' AND ci.created_by_actor_id IS DISTINCT FROM (SELECT app_actor_id()) THEN NULL ELSE ci.excerpt END AS excerpt,
       ci.author_actor_id, ci.author_name, ci.author_address, ci.author_party_id,
       ci.occurred_at, ci.outside, ci.visibility, ci.gone_at,
       cl.linked_by, cl.rule, cl.linked_by_actor_id, cl.linked_at, cl.confirmed_at, cl.unlinked_at
  FROM context_links cl
  JOIN context_items ci ON ci.organization_id = cl.organization_id AND ci.id = cl.context_item_id
 WHERE cl.case_id IN (SELECT id FROM cases)
UNION ALL
SELECT m.id, 'meeting', m.organization_id, m.project_id, mc.case_id,
       m.source, 'meeting', m.platform_meeting ->> 'online_meeting_id', NULL, m.title, NULL,
       m.created_by_actor_id, COALESCE(a.display_name, 'Someone'), NULL, NULL,
       m.starts_at,
       EXISTS (SELECT 1 FROM meeting_attendees ma WHERE ma.meeting_id = m.id AND ma.kind <> 'member'),
       'case', NULL,
       'person', NULL, mc.created_by_actor_id, mc.created_at, NULL, NULL
  FROM meeting_cases mc
  JOIN meetings m ON m.organization_id = mc.organization_id AND m.id = mc.meeting_id
  LEFT JOIN actors a ON a.organization_id = m.organization_id AND a.id = m.created_by_actor_id
 WHERE m.archived_at IS NULL AND mc.case_id IN (SELECT id FROM cases)
UNION ALL
SELECT e.id, 'evidence', e.organization_id, e.project_id, e.case_id,
       v.source, 'document', v.source_item_id, NULL, d.name, NULL,
       e.created_by_actor_id, COALESCE(a.display_name, 'Someone'), NULL, NULL,
       e.created_at, COALESCE(a.kind = 'external_participant', false),
       'case', NULL,
       'person', NULL, e.created_by_actor_id, e.created_at, NULL, NULL
  FROM evidence e
  JOIN document_versions v ON v.organization_id = e.organization_id AND v.id = e.document_version_id
  JOIN documents d ON d.organization_id = e.organization_id AND d.id = e.document_id
  LEFT JOIN actors a ON a.organization_id = e.organization_id AND a.id = e.created_by_actor_id
 WHERE e.kind = 'document' AND v.source NOT IN ('upload', 'authored', 'notes', 'transcript', 'platform_summary')
   AND NOT EXISTS (SELECT 1 FROM evidence n WHERE n.supersedes_evidence_id = e.id);--> statement-breakpoint
GRANT SELECT ON "case_context" TO ofrecord_app;
