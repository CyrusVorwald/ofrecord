-- Drafts, their history, permission rules, and channel modes (ADR 0013, sections 4 and 9;
-- docs/data-model.md, Drafts and Permission rules). Rendered policies below by
-- `pnpm --filter @ofrecord/db render drafts draft_events permission_rules permission_modes`.
CREATE TABLE "draft_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"reason" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "draft_events_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "draft_events_kind_check" CHECK ("draft_events"."kind" in ('made', 'edited', 'reviewed_again', 'sent', 'discarded'))
);
--> statement-breakpoint
CREATE TABLE "drafts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"case_id" uuid,
	"owner_actor_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"input" jsonb NOT NULL,
	"input_hash" text NOT NULL,
	"amended_input" jsonb,
	"provenance" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"base_version" integer,
	"drafted_via" text NOT NULL,
	"why" text[] NOT NULL,
	"decision" jsonb NOT NULL,
	"confirmation" text NOT NULL,
	"changes" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text NOT NULL,
	"discard_reason" text,
	"resolved_at" timestamp with time zone,
	"resolved_by_actor_id" uuid,
	"sent_channel" text,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "drafts_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "drafts_status_check" CHECK ("drafts"."status" in ('open', 'sent', 'discarded', 'superseded')),
	CONSTRAINT "drafts_resolved_check" CHECK (("drafts"."status" = 'open') = ("drafts"."resolved_at" is null)),
	CONSTRAINT "drafts_reason_check" CHECK ("drafts"."discard_reason" is null or "drafts"."status" = 'discarded'),
	CONSTRAINT "drafts_discard_reason_length_check" CHECK (length("drafts"."discard_reason") <= 2000),
	CONSTRAINT "drafts_sent_check" CHECK (("drafts"."status" = 'sent') = ("drafts"."sent_channel" is not null))
);
--> statement-breakpoint
CREATE TABLE "permission_modes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"layer" text NOT NULL,
	"project_id" uuid,
	"owner_actor_id" uuid,
	"channel_kind" text NOT NULL,
	"modes" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "permission_modes_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "permission_modes_place_unique" UNIQUE NULLS NOT DISTINCT("organization_id","layer","project_id","owner_actor_id","channel_kind"),
	CONSTRAINT "permission_modes_layer_check" CHECK ("permission_modes"."layer" in ('organization', 'project', 'person')),
	CONSTRAINT "permission_modes_channel_kind_check" CHECK ("permission_modes"."channel_kind" in ('assistant', 'mcp', 'api')),
	CONSTRAINT "permission_modes_modes_check" CHECK (cardinality("permission_modes"."modes") > 0 and "permission_modes"."modes" <@ array['read_only', 'draft_all', 'default']::text[]),
	CONSTRAINT "permission_modes_project_check" CHECK (("permission_modes"."layer" = 'project') = ("permission_modes"."project_id" is not null)),
	CONSTRAINT "permission_modes_owner_check" CHECK (("permission_modes"."layer" = 'person') = ("permission_modes"."owner_actor_id" is not null)),
	CONSTRAINT "permission_modes_choice_check" CHECK ("permission_modes"."layer" = 'organization' or cardinality("permission_modes"."modes") = 1)
);
--> statement-breakpoint
CREATE TABLE "permission_rules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"layer" text NOT NULL,
	"project_id" uuid,
	"owner_actor_id" uuid,
	"effect" text NOT NULL,
	"name" text NOT NULL,
	"operations" text[] NOT NULL,
	"channels" text[] DEFAULT '{}'::text[] NOT NULL,
	"processes" text[] DEFAULT '{}'::text[] NOT NULL,
	"fields" text[] DEFAULT '{}'::text[] NOT NULL,
	"judge_required" boolean DEFAULT false NOT NULL,
	"examples" jsonb NOT NULL,
	"removed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "permission_rules_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "permission_rules_rule_version_unique" UNIQUE("organization_id","rule_id","version"),
	CONSTRAINT "permission_rules_layer_check" CHECK ("permission_rules"."layer" in ('organization', 'project', 'person')),
	CONSTRAINT "permission_rules_effect_check" CHECK ("permission_rules"."effect" in ('act', 'draft', 'deny')),
	CONSTRAINT "permission_rules_project_check" CHECK (("permission_rules"."layer" = 'project') = ("permission_rules"."project_id" is not null)),
	CONSTRAINT "permission_rules_owner_check" CHECK (("permission_rules"."layer" = 'person') = ("permission_rules"."owner_actor_id" is not null)),
	CONSTRAINT "permission_rules_operations_check" CHECK (cardinality("permission_rules"."operations") > 0),
	CONSTRAINT "permission_rules_version_check" CHECK ("permission_rules"."version" > 0),
	CONSTRAINT "permission_rules_name_check" CHECK (length("permission_rules"."name") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "draft_events" ADD CONSTRAINT "draft_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_events" ADD CONSTRAINT "draft_events_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_events" ADD CONSTRAINT "draft_events_draft_id_fk" FOREIGN KEY ("organization_id","draft_id") REFERENCES "public"."drafts"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_events" ADD CONSTRAINT "draft_events_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_owner_actor_id_fk" FOREIGN KEY ("organization_id","owner_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_resolved_by_actor_id_fk" FOREIGN KEY ("organization_id","resolved_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_modes" ADD CONSTRAINT "permission_modes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_modes" ADD CONSTRAINT "permission_modes_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_modes" ADD CONSTRAINT "permission_modes_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_modes" ADD CONSTRAINT "permission_modes_owner_actor_id_fk" FOREIGN KEY ("organization_id","owner_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_rules" ADD CONSTRAINT "permission_rules_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_rules" ADD CONSTRAINT "permission_rules_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_rules" ADD CONSTRAINT "permission_rules_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_rules" ADD CONSTRAINT "permission_rules_owner_actor_id_fk" FOREIGN KEY ("organization_id","owner_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "draft_events_draft_id_idx" ON "draft_events" USING btree ("draft_id");--> statement-breakpoint
CREATE INDEX "drafts_owner_status_idx" ON "drafts" USING btree ("organization_id","owner_actor_id","status");--> statement-breakpoint
CREATE INDEX "drafts_case_id_idx" ON "drafts" USING btree ("case_id");--> statement-breakpoint
ALTER TABLE "drafts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "drafts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "drafts_select" ON "drafts" FOR SELECT USING ((owner_actor_id = (SELECT app_actor_id()) OR id::text = NULLIF(current_setting('app.draft_audit_id', true), '')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "drafts_insert" ON "drafts" FOR INSERT WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "drafts_update" ON "drafts" FOR UPDATE USING (owner_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (owner_actor_id = (SELECT app_actor_id()) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "drafts" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "drafts" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (amended_input, provenance, base_version, status, discard_reason, resolved_at, resolved_by_actor_id, sent_channel, result) ON "drafts" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER drafts_owner_scope BEFORE INSERT OR UPDATE ON "drafts" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER drafts_frozen_columns BEFORE UPDATE ON "drafts" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('amended_input', 'provenance', 'base_version', 'status', 'discard_reason', 'resolved_at', 'resolved_by_actor_id', 'sent_channel', 'result');--> statement-breakpoint
CREATE TRIGGER drafts_set_updated_at BEFORE UPDATE ON "drafts" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "draft_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "draft_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "draft_events_select" ON "draft_events" FOR SELECT USING (draft_id IN (SELECT id FROM drafts) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "draft_events_insert" ON "draft_events" FOR INSERT WITH CHECK (actor_id = (SELECT app_actor_id()) AND draft_id IN (SELECT id FROM drafts) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
GRANT SELECT, INSERT ON "draft_events" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "draft_events" FROM ofrecord_app;--> statement-breakpoint
ALTER TABLE "permission_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "permission_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "permission_rules_select" ON "permission_rules" FOR SELECT USING ((layer <> 'person' OR owner_actor_id = (SELECT app_actor_id())) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "permission_rules_insert" ON "permission_rules" FOR INSERT WITH CHECK ((layer <> 'person' OR owner_actor_id = (SELECT app_actor_id())) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
GRANT SELECT, INSERT ON "permission_rules" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "permission_rules" FROM ofrecord_app;--> statement-breakpoint
ALTER TABLE "permission_modes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "permission_modes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "permission_modes_select" ON "permission_modes" FOR SELECT USING ((layer <> 'person' OR owner_actor_id = (SELECT app_actor_id())) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "permission_modes_insert" ON "permission_modes" FOR INSERT WITH CHECK ((layer <> 'person' OR owner_actor_id = (SELECT app_actor_id())) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "permission_modes_update" ON "permission_modes" FOR UPDATE USING ((layer <> 'person' OR owner_actor_id = (SELECT app_actor_id())) AND (organization_id = (SELECT session_organization_id()))) WITH CHECK ((layer <> 'person' OR owner_actor_id = (SELECT app_actor_id())) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE POLICY "permission_modes_delete" ON "permission_modes" FOR DELETE USING ((layer <> 'person' OR owner_actor_id = (SELECT app_actor_id())) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
REVOKE UPDATE ON "permission_modes" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "permission_modes" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (modes) ON "permission_modes" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER permission_modes_set_updated_at BEFORE UPDATE ON "permission_modes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
-- An unbound request with no Organization reads the Organizations its identity is an active Member
-- of, for the MCP consent page's chooser (ADR 0013, section 9, Clients).
DROP POLICY "members_select" ON "members";--> statement-breakpoint
CREATE POLICY "members_select" ON "members" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND organization_id = (SELECT app_organization_id()) AND idp_issuer = NULLIF(current_setting('app.idp_issuer', true), '') AND idp_subject = NULLIF(current_setting('app.idp_subject', true), '')) OR ((SELECT app_actor_id()) IS NULL AND (SELECT app_organization_id()) IS NULL AND status = 'active' AND idp_issuer = NULLIF(current_setting('app.idp_issuer', true), '') AND idp_subject = NULLIF(current_setting('app.idp_subject', true), '')));--> statement-breakpoint
DROP POLICY "organizations_select" ON "organizations";--> statement-breakpoint
CREATE POLICY "organizations_select" ON "organizations" FOR SELECT USING (id = (SELECT app_organization_id()) OR (slug = NULLIF(current_setting('app.organization_slug', true), '') AND (SELECT app_actor_id()) IS NULL) OR (SELECT app_is_worker()) OR ((SELECT app_actor_id()) IS NULL AND (SELECT app_organization_id()) IS NULL AND id IN (SELECT organization_id FROM members)));
