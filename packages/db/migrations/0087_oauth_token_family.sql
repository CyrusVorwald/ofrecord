-- An OAuth connection's token family (RFC 9700, section 4.14.2; docs/security.md, MCP clients):
-- every refresh token a connection replaced is kept by its hash, so any one of them coming back ends
-- the connection, not only the last one replaced; `previous_refresh_hash` goes. Rendered policies
-- below by `pnpm --filter @ofrecord/db render oauth_grants oauth_retired_tokens`.
DROP POLICY "oauth_grants_select" ON "oauth_grants";--> statement-breakpoint
CREATE TABLE "oauth_retired_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"oauth_grant_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "oauth_retired_tokens_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "oauth_retired_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
DROP INDEX "oauth_grants_previous_refresh_hash_idx";--> statement-breakpoint
ALTER TABLE "oauth_retired_tokens" ADD CONSTRAINT "oauth_retired_tokens_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_retired_tokens" ADD CONSTRAINT "oauth_retired_tokens_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_retired_tokens" ADD CONSTRAINT "oauth_retired_tokens_oauth_grant_id_fk" FOREIGN KEY ("organization_id","oauth_grant_id") REFERENCES "public"."oauth_grants"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "oauth_retired_tokens_oauth_grant_id_idx" ON "oauth_retired_tokens" USING btree ("oauth_grant_id");--> statement-breakpoint
REVOKE UPDATE ("previous_refresh_hash") ON "oauth_grants" FROM ofrecord_app;--> statement-breakpoint
ALTER TABLE "oauth_grants" DROP COLUMN "previous_refresh_hash";
--> statement-breakpoint
CREATE POLICY "oauth_grants_select" ON "oauth_grants" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND code_hash = NULLIF(current_setting('app.oauth_secret_hash', true), '')) OR ((SELECT app_actor_id()) IS NULL AND access_hash = NULLIF(current_setting('app.oauth_secret_hash', true), '')) OR ((SELECT app_actor_id()) IS NULL AND refresh_hash = NULLIF(current_setting('app.oauth_secret_hash', true), '')));--> statement-breakpoint
ALTER TABLE "oauth_retired_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "oauth_retired_tokens" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "oauth_retired_tokens_select" ON "oauth_retired_tokens" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND token_hash = NULLIF(current_setting('app.oauth_secret_hash', true), '')));--> statement-breakpoint
CREATE POLICY "oauth_retired_tokens_insert" ON "oauth_retired_tokens" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
GRANT SELECT, INSERT ON "oauth_retired_tokens" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "oauth_retired_tokens" FROM ofrecord_app;
