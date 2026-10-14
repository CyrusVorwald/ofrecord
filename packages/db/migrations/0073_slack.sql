-- Approving from Slack (ADR 0014; docs/data-model.md, Chat): the workspaces an Organization added the app
-- to, with each bot token sealed, and `slack` beside `teams` as a platform, a notice channel, and where a case was opened from.
CREATE TABLE "chat_workspaces" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"tenant_id" text NOT NULL,
	"team_id" text,
	"enterprise_id" text,
	"name" text NOT NULL,
	"scopes" text[] NOT NULL,
	"token_sealed" text,
	"revoked_at" timestamp with time zone,
	"revoked_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "chat_workspaces_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "chat_workspaces_platform_check" CHECK ("chat_workspaces"."platform" in ('teams', 'slack')),
	CONSTRAINT "chat_workspaces_token_check" CHECK ("chat_workspaces"."revoked_at" is not null or "chat_workspaces"."token_sealed" is not null),
	CONSTRAINT "chat_workspaces_revoked_by_check" CHECK ("chat_workspaces"."revoked_by_actor_id" is null or "chat_workspaces"."revoked_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "assignment_notices" DROP CONSTRAINT "assignment_notices_channel_check";--> statement-breakpoint
ALTER TABLE "case_opens" DROP CONSTRAINT "case_opens_channel_check";--> statement-breakpoint
ALTER TABLE "chat_cards" DROP CONSTRAINT "chat_cards_platform_check";--> statement-breakpoint
ALTER TABLE "chat_identities" DROP CONSTRAINT "chat_identities_platform_check";--> statement-breakpoint
ALTER TABLE "chat_interactions" DROP CONSTRAINT "chat_interactions_platform_check";--> statement-breakpoint
ALTER TABLE "chat_workspaces" ADD CONSTRAINT "chat_workspaces_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_workspaces" ADD CONSTRAINT "chat_workspaces_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_workspaces" ADD CONSTRAINT "chat_workspaces_revoked_by_actor_id_fk" FOREIGN KEY ("organization_id","revoked_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_workspaces_live_unique" ON "chat_workspaces" USING btree ("organization_id","platform","tenant_id") WHERE "chat_workspaces"."revoked_at" is null;--> statement-breakpoint
ALTER TABLE "assignment_notices" ADD CONSTRAINT "assignment_notices_channel_check" CHECK ("assignment_notices"."channel" in ('email', 'teams', 'slack'));--> statement-breakpoint
ALTER TABLE "case_opens" ADD CONSTRAINT "case_opens_channel_check" CHECK ("case_opens"."channel" in ('web', 'email', 'teams', 'slack'));--> statement-breakpoint
ALTER TABLE "chat_cards" ADD CONSTRAINT "chat_cards_platform_check" CHECK ("chat_cards"."platform" in ('teams', 'slack'));--> statement-breakpoint
ALTER TABLE "chat_identities" ADD CONSTRAINT "chat_identities_platform_check" CHECK ("chat_identities"."platform" in ('teams', 'slack'));--> statement-breakpoint
ALTER TABLE "chat_interactions" ADD CONSTRAINT "chat_interactions_platform_check" CHECK ("chat_interactions"."platform" in ('teams', 'slack'));
--> statement-breakpoint
-- Rendered by `pnpm --filter @ofrecord/db render chat_workspaces`.
ALTER TABLE "chat_workspaces" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chat_workspaces" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "chat_workspaces_select" ON "chat_workspaces" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "chat_workspaces_insert" ON "chat_workspaces" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "chat_workspaces_update" ON "chat_workspaces" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "chat_workspaces" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "chat_workspaces" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (name, scopes, token_sealed, revoked_at, revoked_by_actor_id) ON "chat_workspaces" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER chat_workspaces_set_updated_at BEFORE UPDATE ON "chat_workspaces" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
