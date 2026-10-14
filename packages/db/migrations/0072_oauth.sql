-- The organization's list of OAuth clients and each member's connection of one (ADR 0013, section 9;
-- docs/data-model.md, OAuth). Codes and tokens are stored as their hashes.
CREATE TABLE "oauth_clients" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"redirect_uris" text[] NOT NULL,
	"access" text NOT NULL,
	"api_version" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "oauth_clients_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "oauth_clients_organization_id_slug_unique" UNIQUE("organization_id","slug"),
	CONSTRAINT "oauth_clients_kind_check" CHECK ("oauth_clients"."kind" in ('metadata_document', 'registered')),
	CONSTRAINT "oauth_clients_access_check" CHECK ("oauth_clients"."access" in ('read', 'write')),
	CONSTRAINT "oauth_clients_revoked_check" CHECK (("oauth_clients"."revoked_at" is null) = ("oauth_clients"."revoked_by_actor_id" is null))
);
--> statement-breakpoint
CREATE TABLE "oauth_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"oauth_client_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"resource" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_hash" text NOT NULL,
	"code_challenge" text NOT NULL,
	"code_expires_at" timestamp with time zone NOT NULL,
	"code_used_at" timestamp with time zone,
	"access_hash" text,
	"access_expires_at" timestamp with time zone,
	"refresh_hash" text,
	"refresh_expires_at" timestamp with time zone,
	"previous_refresh_hash" text,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "oauth_grants_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "oauth_grants_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "oauth_grants_access_hash_unique" UNIQUE("access_hash"),
	CONSTRAINT "oauth_grants_refresh_hash_unique" UNIQUE("refresh_hash"),
	CONSTRAINT "oauth_grants_scope_check" CHECK ("oauth_grants"."scope" in ('read', 'read write')),
	CONSTRAINT "oauth_grants_tokens_check" CHECK (("oauth_grants"."access_hash" is null) = ("oauth_grants"."code_used_at" is null) and ("oauth_grants"."access_hash" is null) = ("oauth_grants"."refresh_hash" is null))
);
--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD CONSTRAINT "oauth_clients_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD CONSTRAINT "oauth_clients_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD CONSTRAINT "oauth_clients_revoked_by_actor_id_fk" FOREIGN KEY ("organization_id","revoked_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_oauth_client_id_fk" FOREIGN KEY ("organization_id","oauth_client_id") REFERENCES "public"."oauth_clients"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_clients_live_unique" ON "oauth_clients" USING btree ("organization_id","client_id") WHERE "oauth_clients"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "oauth_grants_previous_refresh_hash_idx" ON "oauth_grants" USING btree ("previous_refresh_hash");--> statement-breakpoint
CREATE INDEX "oauth_grants_oauth_client_id_idx" ON "oauth_grants" USING btree ("oauth_client_id");--> statement-breakpoint
CREATE INDEX "oauth_grants_actor_id_idx" ON "oauth_grants" USING btree ("actor_id");--> statement-breakpoint
-- Rendered by `pnpm --filter @ofrecord/db render oauth_clients oauth_grants`.
ALTER TABLE "oauth_clients" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "oauth_clients" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "oauth_clients_select" ON "oauth_clients" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "oauth_clients_insert" ON "oauth_clients" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "oauth_clients_update" ON "oauth_clients" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "oauth_clients" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "oauth_clients" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (revoked_at, revoked_by_actor_id) ON "oauth_clients" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER oauth_clients_set_updated_at BEFORE UPDATE ON "oauth_clients" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "oauth_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "oauth_grants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "oauth_grants_select" ON "oauth_grants" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND code_hash = NULLIF(current_setting('app.oauth_secret_hash', true), '')) OR ((SELECT app_actor_id()) IS NULL AND access_hash = NULLIF(current_setting('app.oauth_secret_hash', true), '')) OR ((SELECT app_actor_id()) IS NULL AND refresh_hash = NULLIF(current_setting('app.oauth_secret_hash', true), '')) OR ((SELECT app_actor_id()) IS NULL AND previous_refresh_hash = NULLIF(current_setting('app.oauth_secret_hash', true), '')));--> statement-breakpoint
CREATE POLICY "oauth_grants_insert" ON "oauth_grants" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "oauth_grants_update" ON "oauth_grants" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "oauth_grants" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "oauth_grants" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (code_used_at, access_hash, access_expires_at, refresh_hash, refresh_expires_at, previous_refresh_hash, revoked_at) ON "oauth_grants" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER oauth_grants_set_updated_at BEFORE UPDATE ON "oauth_grants" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
