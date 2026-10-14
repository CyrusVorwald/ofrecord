-- Approval cards in Teams (ADR 0018; docs/data-model.md, Chat): a person's chat identity, each copy
-- of a card, and each press of a decision button, once. The presses are append-only.
CREATE TABLE "chat_cards" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"assignment_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"chat_identity_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"state" text NOT NULL,
	"line" text,
	"shown_version" bigint NOT NULL,
	"evidence_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"service_url" text,
	"conversation_id" text,
	"message_id" text,
	"revision" integer DEFAULT 1 NOT NULL,
	"rendered_revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "chat_cards_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "chat_cards_assignment_id_actor_id_platform_unique" UNIQUE("assignment_id","actor_id","platform"),
	CONSTRAINT "chat_cards_platform_check" CHECK ("chat_cards"."platform" in ('teams')),
	CONSTRAINT "chat_cards_state_check" CHECK ("chat_cards"."state" in ('open', 'recording', 'decided', 'refused', 'failed', 'closed')),
	CONSTRAINT "chat_cards_message_check" CHECK ("chat_cards"."message_id" is null or "chat_cards"."conversation_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "chat_identities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"app_user_id" text,
	"display_name" text,
	"basis" text NOT NULL,
	"service_url" text,
	"conversation_id" text,
	"connect_nonce" text,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "chat_identities_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "chat_identities_connect_nonce_unique" UNIQUE("connect_nonce"),
	CONSTRAINT "chat_identities_platform_check" CHECK ("chat_identities"."platform" in ('teams')),
	CONSTRAINT "chat_identities_basis_check" CHECK ("chat_identities"."basis" in ('connected', 'entra_same_tenant')),
	CONSTRAINT "chat_identities_conversation_check" CHECK (("chat_identities"."service_url" is null) = ("chat_identities"."conversation_id" is null))
);
--> statement-breakpoint
CREATE TABLE "chat_interactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"chat_card_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"interaction_id" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "chat_interactions_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "chat_interactions_interaction_unique" UNIQUE("organization_id","platform","interaction_id"),
	CONSTRAINT "chat_interactions_platform_check" CHECK ("chat_interactions"."platform" in ('teams'))
);
--> statement-breakpoint
ALTER TABLE "chat_cards" ADD CONSTRAINT "chat_cards_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_cards" ADD CONSTRAINT "chat_cards_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_cards" ADD CONSTRAINT "chat_cards_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_cards" ADD CONSTRAINT "chat_cards_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_cards" ADD CONSTRAINT "chat_cards_assignment_id_fk" FOREIGN KEY ("organization_id","assignment_id") REFERENCES "public"."assignments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_cards" ADD CONSTRAINT "chat_cards_chat_identity_id_fk" FOREIGN KEY ("organization_id","chat_identity_id") REFERENCES "public"."chat_identities"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_cards" ADD CONSTRAINT "chat_cards_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_identities" ADD CONSTRAINT "chat_identities_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_identities" ADD CONSTRAINT "chat_identities_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_identities" ADD CONSTRAINT "chat_identities_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_interactions" ADD CONSTRAINT "chat_interactions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_interactions" ADD CONSTRAINT "chat_interactions_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_interactions" ADD CONSTRAINT "chat_interactions_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_interactions" ADD CONSTRAINT "chat_interactions_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_interactions" ADD CONSTRAINT "chat_interactions_chat_card_id_fk" FOREIGN KEY ("organization_id","chat_card_id") REFERENCES "public"."chat_cards"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_interactions" ADD CONSTRAINT "chat_interactions_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_cards_case_id_state_idx" ON "chat_cards" USING btree ("case_id","state");--> statement-breakpoint
CREATE INDEX "chat_cards_chat_identity_id_idx" ON "chat_cards" USING btree ("chat_identity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chat_identities_account_unique" ON "chat_identities" USING btree ("organization_id","platform","tenant_id","user_id") WHERE "chat_identities"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "chat_identities_actor_id_idx" ON "chat_identities" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "chat_interactions_chat_card_id_idx" ON "chat_interactions" USING btree ("chat_card_id");--> statement-breakpoint
-- Rendered by `pnpm --filter @ofrecord/db render chat_identities chat_cards chat_interactions`.
ALTER TABLE "chat_identities" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chat_identities" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "chat_identities_select" ON "chat_identities" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "chat_identities_insert" ON "chat_identities" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "chat_identities_update" ON "chat_identities" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "chat_identities" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "chat_identities" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (app_user_id, display_name, basis, service_url, conversation_id, revoked_at) ON "chat_identities" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER chat_identities_set_updated_at BEFORE UPDATE ON "chat_identities" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "chat_cards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chat_cards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "chat_cards_select" ON "chat_cards" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "chat_cards_insert" ON "chat_cards" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "chat_cards_update" ON "chat_cards" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "chat_cards" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "chat_cards" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (state, line, shown_version, evidence_ids, service_url, conversation_id, message_id, revision, rendered_revision) ON "chat_cards" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER chat_cards_owner_scope BEFORE INSERT OR UPDATE ON "chat_cards" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER chat_cards_set_updated_at BEFORE UPDATE ON "chat_cards" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "chat_interactions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chat_interactions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "chat_interactions_select" ON "chat_interactions" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "chat_interactions_insert" ON "chat_interactions" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "chat_interactions" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "chat_interactions" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER chat_interactions_owner_scope BEFORE INSERT OR UPDATE ON "chat_interactions" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');
