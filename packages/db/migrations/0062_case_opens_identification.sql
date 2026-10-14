-- Wave 4, slice D (docs/audit-package.md, Certificate; docs/security.md, Identification at decision):
-- case_opens, the first open of an Assignment or of a cited Document Version by one person, at most
-- once each and append-only; and on each Decision how its person was identified, the sign-in issuer
-- it rests on, and two columns reserved for the high-assurance mode (owner decision 8), null today.
CREATE TABLE "case_opens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"assignment_id" uuid,
	"document_version_id" uuid,
	"document_id" uuid,
	"channel" text NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "case_opens_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "case_opens_channel_check" CHECK ("case_opens"."channel" in ('web', 'email', 'teams')),
	CONSTRAINT "case_opens_object_check" CHECK (("case_opens"."assignment_id" is not null and "case_opens"."document_version_id" is null and "case_opens"."document_id" is null) or ("case_opens"."assignment_id" is null and "case_opens"."document_version_id" is not null and "case_opens"."document_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "decisions" ADD COLUMN "identification_method" text;--> statement-breakpoint
ALTER TABLE "decisions" ADD COLUMN "identity_provider" text;--> statement-breakpoint
ALTER TABLE "decisions" ADD COLUMN "reauthenticated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "decisions" ADD COLUMN "signature_meaning" text;--> statement-breakpoint
ALTER TABLE "case_opens" ADD CONSTRAINT "case_opens_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_opens" ADD CONSTRAINT "case_opens_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_opens" ADD CONSTRAINT "case_opens_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_opens" ADD CONSTRAINT "case_opens_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_opens" ADD CONSTRAINT "case_opens_assignment_id_fk" FOREIGN KEY ("organization_id","assignment_id") REFERENCES "public"."assignments"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_opens" ADD CONSTRAINT "case_opens_document_version_id_fk" FOREIGN KEY ("organization_id","document_id","document_version_id") REFERENCES "public"."document_versions"("organization_id","document_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_opens" ADD CONSTRAINT "case_opens_actor_id_fk" FOREIGN KEY ("organization_id","actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "case_opens_assignment_unique" ON "case_opens" USING btree ("assignment_id","actor_id") WHERE "case_opens"."assignment_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "case_opens_version_unique" ON "case_opens" USING btree ("case_id","document_version_id","actor_id") WHERE "case_opens"."document_version_id" is not null;--> statement-breakpoint
CREATE INDEX "case_opens_case_id_opened_at_idx" ON "case_opens" USING btree ("case_id","opened_at");--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_identification_method_check" CHECK ("decisions"."identification_method" in ('signed_in', 'email_link', 'email_link_signed_in', 'participant_link', 'chat_connected', 'chat_same_tenant', 'api_token', 'check', 'system'));
--> statement-breakpoint
-- Decisions recorded before this read their method from their channel and Actor; the frozen-column
-- guard stands aside for this one statement, which only the migration runs.
ALTER TABLE "decisions" DISABLE TRIGGER "decisions_frozen_columns";--> statement-breakpoint
UPDATE "decisions" d SET "identification_method" = CASE
    WHEN a.kind = 'check' THEN 'check'
    WHEN a.kind IN ('system', 'automation') OR d.channel IN ('system', 'import', 'fac') THEN 'system'
    WHEN a.kind = 'external_participant' THEN 'participant_link'
    WHEN d.channel = 'email' THEN 'email_link'
    WHEN d.channel = 'teams' THEN 'chat_connected'
    WHEN d.channel = 'api' OR d.channel LIKE 'mcp:%' OR a.kind IN ('api_token', 'agent') THEN 'api_token'
    ELSE 'signed_in' END
  FROM "actors" a WHERE a.id = d.actor_id;--> statement-breakpoint
ALTER TABLE "decisions" ENABLE TRIGGER "decisions_frozen_columns";--> statement-breakpoint
ALTER TABLE "decisions" ALTER COLUMN "identification_method" SET NOT NULL;--> statement-breakpoint
-- Rendered by `pnpm --filter @ofrecord/db render case_opens`.
ALTER TABLE "case_opens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "case_opens" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "case_opens_select" ON "case_opens" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
CREATE POLICY "case_opens_insert" ON "case_opens" FOR INSERT WITH CHECK ((actor_id = (SELECT app_actor_id()) OR (SELECT app_actor_id()) = (SELECT system_actor_id FROM organizations WHERE id = (SELECT session_organization_id()))) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
GRANT SELECT, INSERT ON "case_opens" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "case_opens" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER case_opens_owner_scope BEFORE INSERT OR UPDATE ON "case_opens" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');
