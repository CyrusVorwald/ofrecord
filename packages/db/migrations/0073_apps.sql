-- Apps, their Installations, and webhooks (ADR 0014, sections 1 to 3; docs/data-model.md, Apps
-- and webhooks). An App Actor is an Actor kind of its own; a Case may carry the request's
-- reference in the system that sent it. Secrets and tokens are stored as hashes, and signing
-- secrets encrypted through the KMS port.
CREATE TABLE "case_callbacks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"installation_id" uuid NOT NULL,
	"url" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"cursor" bigint DEFAULT 0 NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "case_callbacks_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "case_callbacks_end_reason_check" CHECK ("case_callbacks"."end_reason" in ('case_ended', 'cancelled', 'expired', 'receiver_ended', 'uninstalled')),
	CONSTRAINT "case_callbacks_ended_check" CHECK (("case_callbacks"."ended_at" is null) = ("case_callbacks"."end_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "installation_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"installation_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"operations" text[],
	"assertion_jti" text,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "installation_tokens_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "installation_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "installation_tokens_installation_id_assertion_jti_unique" UNIQUE("installation_id","assertion_jti")
);
--> statement-breakpoint
CREATE TABLE "installations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"secret_hash" text NOT NULL,
	"public_key" jsonb,
	"api_version" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"manifest" jsonb NOT NULL,
	"sensitive" text[] DEFAULT '{}'::text[] NOT NULL,
	"project_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"pending_manifest" jsonb,
	"pending_at" timestamp with time zone,
	"approved_by_actor_id" uuid NOT NULL,
	"approved_at" timestamp with time zone NOT NULL,
	"uninstalled_at" timestamp with time zone,
	"uninstalled_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "installations_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "installations_client_id_unique" UNIQUE("client_id"),
	CONSTRAINT "installations_secret_hash_unique" UNIQUE("secret_hash"),
	CONSTRAINT "installations_actor_id_unique" UNIQUE("actor_id"),
	CONSTRAINT "installations_uninstalled_check" CHECK (("installations"."uninstalled_at" is null) = ("installations"."uninstalled_by_actor_id" is null)),
	CONSTRAINT "installations_pending_check" CHECK (("installations"."pending_manifest" is null) = ("installations"."pending_at" is null)),
	CONSTRAINT "installations_projects_check" CHECK (cardinality("installations"."project_ids") > 0)
);
--> statement-breakpoint
CREATE TABLE "signing_secrets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"webhook_id" uuid,
	"installation_id" uuid,
	"ciphertext" text NOT NULL,
	"hint" text NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "signing_secrets_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "signing_secrets_owner_check" CHECK (num_nonnulls("signing_secrets"."webhook_id", "signing_secrets"."installation_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"webhook_id" uuid,
	"case_callback_id" uuid,
	"event_id" uuid,
	"event_type" text NOT NULL,
	"body" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "webhook_deliveries_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "webhook_deliveries_status_check" CHECK ("webhook_deliveries"."status" in ('pending', 'delivered', 'failed', 'cancelled')),
	CONSTRAINT "webhook_deliveries_target_check" CHECK (num_nonnulls("webhook_deliveries"."webhook_id", "webhook_deliveries"."case_callback_id") = 1),
	CONSTRAINT "webhook_deliveries_delivered_check" CHECK (("webhook_deliveries"."status" = 'delivered') = ("webhook_deliveries"."delivered_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "webhook_delivery_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"delivery_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"requested_by_actor_id" uuid,
	"url" text NOT NULL,
	"request_headers" jsonb NOT NULL,
	"status_code" integer,
	"response_body" text,
	"response_headers" jsonb NOT NULL,
	"error" text,
	"duration_ms" integer NOT NULL,
	"attempted_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "webhook_delivery_attempts_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "webhook_delivery_attempts_delivery_id_number_unique" UNIQUE("delivery_id","number")
);
--> statement-breakpoint
CREATE TABLE "webhooks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"owner_actor_id" uuid NOT NULL,
	"installation_id" uuid,
	"url" text NOT NULL,
	"description" text,
	"events" text[] DEFAULT '{}'::text[] NOT NULL,
	"api_version" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"disabled_reason" text,
	"disabled_at" timestamp with time zone,
	"cursor" bigint DEFAULT 0 NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by_actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "webhooks_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "webhooks_status_check" CHECK ("webhooks"."status" in ('active', 'disabled')),
	CONSTRAINT "webhooks_disabled_reason_check" CHECK ("webhooks"."disabled_reason" in ('by_owner', 'failing')),
	CONSTRAINT "webhooks_disabled_check" CHECK (("webhooks"."status" = 'disabled') = ("webhooks"."disabled_at" is not null) and ("webhooks"."disabled_at" is null) = ("webhooks"."disabled_reason" is null)),
	CONSTRAINT "webhooks_deleted_check" CHECK (("webhooks"."deleted_at" is null) = ("webhooks"."deleted_by_actor_id" is null))
);
--> statement-breakpoint
ALTER TABLE "decisions" DROP CONSTRAINT "decisions_identification_method_check";--> statement-breakpoint
ALTER TABLE "actors" DROP CONSTRAINT "actors_kind_check";--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN "external_source" text;--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN "external_url" text;--> statement-breakpoint
ALTER TABLE "cases" ADD COLUMN "external_app" text;--> statement-breakpoint
ALTER TABLE "case_callbacks" ADD CONSTRAINT "case_callbacks_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_callbacks" ADD CONSTRAINT "case_callbacks_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_callbacks" ADD CONSTRAINT "case_callbacks_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_callbacks" ADD CONSTRAINT "case_callbacks_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_callbacks" ADD CONSTRAINT "case_callbacks_installation_id_fk" FOREIGN KEY ("organization_id","installation_id") REFERENCES "public"."installations"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installation_tokens" ADD CONSTRAINT "installation_tokens_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installation_tokens" ADD CONSTRAINT "installation_tokens_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installation_tokens" ADD CONSTRAINT "installation_tokens_installation_id_fk" FOREIGN KEY ("organization_id","installation_id") REFERENCES "public"."installations"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installations" ADD CONSTRAINT "installations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installations" ADD CONSTRAINT "installations_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installations" ADD CONSTRAINT "installations_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installations" ADD CONSTRAINT "installations_approved_by_actor_id_fk" FOREIGN KEY ("organization_id","approved_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installations" ADD CONSTRAINT "installations_uninstalled_by_actor_id_fk" FOREIGN KEY ("organization_id","uninstalled_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_secrets" ADD CONSTRAINT "signing_secrets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_secrets" ADD CONSTRAINT "signing_secrets_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_secrets" ADD CONSTRAINT "signing_secrets_webhook_id_fk" FOREIGN KEY ("organization_id","webhook_id") REFERENCES "public"."webhooks"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_secrets" ADD CONSTRAINT "signing_secrets_installation_id_fk" FOREIGN KEY ("organization_id","installation_id") REFERENCES "public"."installations"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_webhook_id_fk" FOREIGN KEY ("organization_id","webhook_id") REFERENCES "public"."webhooks"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_case_callback_id_fk" FOREIGN KEY ("organization_id","case_callback_id") REFERENCES "public"."case_callbacks"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_delivery_attempts" ADD CONSTRAINT "webhook_delivery_attempts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_delivery_attempts" ADD CONSTRAINT "webhook_delivery_attempts_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_delivery_attempts" ADD CONSTRAINT "webhook_delivery_attempts_delivery_id_fk" FOREIGN KEY ("organization_id","delivery_id") REFERENCES "public"."webhook_deliveries"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_delivery_attempts" ADD CONSTRAINT "webhook_delivery_attempts_requested_by_actor_id_fk" FOREIGN KEY ("organization_id","requested_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_owner_actor_id_fk" FOREIGN KEY ("organization_id","owner_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_deleted_by_actor_id_fk" FOREIGN KEY ("organization_id","deleted_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_installation_id_fk" FOREIGN KEY ("organization_id","installation_id") REFERENCES "public"."installations"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "case_callbacks_case_id_idx" ON "case_callbacks" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "case_callbacks_installation_id_idx" ON "case_callbacks" USING btree ("installation_id");--> statement-breakpoint
CREATE INDEX "installation_tokens_installation_id_idx" ON "installation_tokens" USING btree ("installation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "installations_live_slug_unique" ON "installations" USING btree ("organization_id","slug") WHERE "installations"."uninstalled_at" is null;--> statement-breakpoint
CREATE INDEX "signing_secrets_webhook_id_idx" ON "signing_secrets" USING btree ("webhook_id");--> statement-breakpoint
CREATE INDEX "signing_secrets_installation_id_idx" ON "signing_secrets" USING btree ("installation_id");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_webhook_id_id_idx" ON "webhook_deliveries" USING btree ("webhook_id","id");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_case_callback_id_idx" ON "webhook_deliveries" USING btree ("case_callback_id");--> statement-breakpoint
CREATE INDEX "webhooks_owner_actor_id_idx" ON "webhooks" USING btree ("owner_actor_id");--> statement-breakpoint
CREATE INDEX "webhooks_installation_id_idx" ON "webhooks" USING btree ("installation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cases_external_ref_unique" ON "cases" USING btree ("organization_id",coalesce("external_app", ''),"external_source","external_id") WHERE "cases"."external_source" is not null;--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_identification_method_check" CHECK ("decisions"."identification_method" in ('signed_in', 'email_link', 'email_link_signed_in', 'participant_link', 'chat_connected', 'chat_same_tenant', 'api_token', 'check', 'system', 'agent', 'app'));--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_external_ref_check" CHECK (("cases"."external_source" is null) = ("cases"."external_id" is null) and ("cases"."external_source" is not null or ("cases"."external_url" is null and "cases"."external_app" is null)));--> statement-breakpoint
ALTER TABLE "actors" ADD CONSTRAINT "actors_kind_check" CHECK ("actors"."kind" in ('member', 'external_participant', 'agent', 'automation', 'api_token', 'system', 'check', 'app'));--> statement-breakpoint
-- Rendered by `pnpm --filter @ofrecord/db render installations installation_tokens signing_secrets webhooks case_callbacks webhook_deliveries webhook_delivery_attempts`.
ALTER TABLE "installations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "installations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "installations_select" ON "installations" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND client_id = NULLIF(current_setting('app.installation_client_id', true), '')));--> statement-breakpoint
CREATE POLICY "installations_insert" ON "installations" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "installations_update" ON "installations" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "installations" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "installations" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (name, public_key, api_version, version, manifest, sensitive, project_ids, pending_manifest, pending_at, approved_by_actor_id, approved_at, uninstalled_at, uninstalled_by_actor_id) ON "installations" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER installations_set_updated_at BEFORE UPDATE ON "installations" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "installation_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "installation_tokens" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "installation_tokens_select" ON "installation_tokens" FOR SELECT USING (organization_id = (SELECT session_organization_id()) OR ((SELECT app_actor_id()) IS NULL AND token_hash = NULLIF(current_setting('app.installation_token_hash', true), '')));--> statement-breakpoint
CREATE POLICY "installation_tokens_insert" ON "installation_tokens" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "installation_tokens_update" ON "installation_tokens" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "installation_tokens" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "installation_tokens" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (revoked_at) ON "installation_tokens" TO ofrecord_app;--> statement-breakpoint
ALTER TABLE "signing_secrets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "signing_secrets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "signing_secrets_select" ON "signing_secrets" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "signing_secrets_insert" ON "signing_secrets" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "signing_secrets_update" ON "signing_secrets" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "signing_secrets" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "signing_secrets" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (expires_at) ON "signing_secrets" TO ofrecord_app;--> statement-breakpoint
ALTER TABLE "webhooks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "webhooks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "webhooks_select" ON "webhooks" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "webhooks_insert" ON "webhooks" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "webhooks_update" ON "webhooks" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "webhooks" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "webhooks" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (url, description, events, status, disabled_reason, disabled_at, cursor, deleted_at, deleted_by_actor_id) ON "webhooks" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER webhooks_set_updated_at BEFORE UPDATE ON "webhooks" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "case_callbacks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_callbacks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "case_callbacks_select" ON "case_callbacks" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "case_callbacks_insert" ON "case_callbacks" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
CREATE POLICY "case_callbacks_update" ON "case_callbacks" FOR UPDATE USING (project_id = ANY((SELECT visible_project_ids())::uuid[])) WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
REVOKE UPDATE ON "case_callbacks" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "case_callbacks" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (cursor, ended_at, end_reason) ON "case_callbacks" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER case_callbacks_owner_scope BEFORE INSERT OR UPDATE ON "case_callbacks" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
CREATE TRIGGER case_callbacks_set_updated_at BEFORE UPDATE ON "case_callbacks" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "webhook_deliveries_select" ON "webhook_deliveries" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "webhook_deliveries_insert" ON "webhook_deliveries" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "webhook_deliveries_update" ON "webhook_deliveries" FOR UPDATE USING (organization_id = (SELECT session_organization_id())) WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
REVOKE UPDATE ON "webhook_deliveries" FROM ofrecord_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "webhook_deliveries" TO ofrecord_app;--> statement-breakpoint
GRANT UPDATE (status, attempts, next_attempt_at, delivered_at) ON "webhook_deliveries" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER webhook_deliveries_set_updated_at BEFORE UPDATE ON "webhook_deliveries" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "webhook_delivery_attempts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "webhook_delivery_attempts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "webhook_delivery_attempts_select" ON "webhook_delivery_attempts" FOR SELECT USING (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
CREATE POLICY "webhook_delivery_attempts_insert" ON "webhook_delivery_attempts" FOR INSERT WITH CHECK (organization_id = (SELECT session_organization_id()));--> statement-breakpoint
GRANT SELECT, INSERT ON "webhook_delivery_attempts" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "webhook_delivery_attempts" FROM ofrecord_app;--> statement-breakpoint
-- An App Actor is disabled when its App is uninstalled (ADR 0014, section 1).
DROP POLICY "actors_update" ON "actors";--> statement-breakpoint
CREATE POLICY "actors_update" ON "actors" FOR UPDATE USING (kind IN ('external_participant', 'app') AND (organization_id = (SELECT session_organization_id()))) WITH CHECK (kind IN ('external_participant', 'app') AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
-- An App Actor holds actor grants too, in its Installation's Projects (ADR 0014, section 1).
DROP POLICY "actor_grants_insert" ON "actor_grants";--> statement-breakpoint
CREATE POLICY "actor_grants_insert" ON "actor_grants" FOR INSERT WITH CHECK (actor_id IN (SELECT id FROM actors WHERE kind IN ('check', 'app')) AND (organization_id = (SELECT session_organization_id())));--> statement-breakpoint
CREATE OR REPLACE FUNCTION actor_grants_guard_insert() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM actors a WHERE a.id = NEW.actor_id AND a.kind IN ('check', 'app')) THEN
    RAISE EXCEPTION 'An actor grant binds the Check Actor or an App Actor alone.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$fn$;--> statement-breakpoint
-- The visibility functions read an enabled App Actor's grants beside the Check Actor's, so row-level
-- security reads an App as it reads anyone: it sees only the Projects it was installed in.
CREATE OR REPLACE FUNCTION visible_project_ids() RETURNS uuid[]
  LANGUAGE plpgsql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN ARRAY(
      SELECT rg.project_id
        FROM role_grants rg
        JOIN members m ON m.id = rg.member_id
       WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
         AND rg.project_id IS NOT NULL AND session_organization_id() IS NOT NULL
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id IN (
         SELECT rg.organization_id
           FROM role_grants rg
           JOIN members m ON m.id = rg.member_id
          WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
            AND rg.project_id IS NULL AND session_organization_id() IS NOT NULL)
      UNION
      SELECT ag.project_id
        FROM actor_grants ag
        JOIN actors a ON a.id = ag.actor_id
         AND (a.kind = 'check' OR (a.kind = 'app' AND a.disabled_at IS NULL))
       WHERE ag.actor_id = app_actor_id() AND ag.revoked_at IS NULL
         AND session_organization_id() IS NOT NULL
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id = session_organization_id()
         AND EXISTS (SELECT 1 FROM actors a WHERE a.id = app_actor_id() AND a.kind = 'system')
  ); END $fn$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION permitted_project_ids(permission text) RETURNS uuid[]
  LANGUAGE plpgsql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = pg_catalog, public
  AS $fn$ BEGIN RETURN ARRAY(
      SELECT rg.project_id
        FROM role_grants rg
        JOIN members m ON m.id = rg.member_id
        JOIN roles r ON r.id = rg.role_id
       WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
         AND rg.project_id IS NOT NULL AND permission = ANY(r.permissions)
         AND session_organization_id() IS NOT NULL
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id IN (
         SELECT rg.organization_id
           FROM role_grants rg
           JOIN members m ON m.id = rg.member_id
           JOIN roles r ON r.id = rg.role_id
          WHERE m.actor_id = app_actor_id() AND m.status = 'active' AND rg.revoked_at IS NULL
            AND rg.project_id IS NULL AND permission = ANY(r.permissions)
            AND session_organization_id() IS NOT NULL)
      UNION
      SELECT ag.project_id
        FROM actor_grants ag
        JOIN actors a ON a.id = ag.actor_id
         AND (a.kind = 'check' OR (a.kind = 'app' AND a.disabled_at IS NULL))
       WHERE ag.actor_id = app_actor_id() AND ag.revoked_at IS NULL
         AND ag.permission = permitted_project_ids.permission AND session_organization_id() IS NOT NULL
      UNION
      SELECT p.id
        FROM projects p
       WHERE p.organization_id = session_organization_id()
         AND EXISTS (SELECT 1 FROM actors a WHERE a.id = app_actor_id() AND a.kind = 'system')
  ); END $fn$;
