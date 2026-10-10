-- An Audit package over several Cases of one Project (C7b; docs/audit-package.md, Inputs): the request's
-- Case is null and `audit_package_cases` names its Cases, insert-only, read as its package is; the
-- filter that chose them is stored with the request. A package's requester now reads it whatever Cases
-- they read (docs/tenancy-and-authorization.md, Case ownership), and a package's events are read only
-- where the package is.
CREATE TABLE "audit_package_cases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"audit_package_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "audit_package_cases_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "audit_package_cases_audit_package_id_position_unique" UNIQUE("audit_package_id","position"),
	CONSTRAINT "audit_package_cases_audit_package_id_case_id_unique" UNIQUE("audit_package_id","case_id")
);
--> statement-breakpoint
ALTER TABLE "audit_packages" ALTER COLUMN "case_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD COLUMN "case_filter" jsonb;--> statement-breakpoint
ALTER TABLE "audit_package_cases" ADD CONSTRAINT "audit_package_cases_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_cases" ADD CONSTRAINT "audit_package_cases_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_cases" ADD CONSTRAINT "audit_package_cases_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_cases" ADD CONSTRAINT "audit_package_cases_audit_package_id_fk" FOREIGN KEY ("organization_id","audit_package_id") REFERENCES "public"."audit_packages"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_cases" ADD CONSTRAINT "audit_package_cases_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_package_cases_case_id_idx" ON "audit_package_cases" USING btree ("case_id");--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_case_filter_check" CHECK ("audit_packages"."case_filter" is null or jsonb_typeof("audit_packages"."case_filter") = 'array');--> statement-breakpoint
ALTER TABLE "audit_package_cases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_package_cases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "audit_package_cases_select" ON "audit_package_cases" FOR SELECT USING (audit_package_id IN (SELECT id FROM audit_packages) AND (project_id = ANY((SELECT visible_project_ids())::uuid[])));--> statement-breakpoint
CREATE POLICY "audit_package_cases_insert" ON "audit_package_cases" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "audit_package_cases" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "audit_package_cases" FROM ofrecord_app;--> statement-breakpoint
CREATE TRIGGER audit_package_cases_owner_scope BEFORE INSERT OR UPDATE ON "audit_package_cases" FOR EACH ROW EXECUTE FUNCTION enforce_owner_scope('case_id', 'cases', 'case');--> statement-breakpoint
DROP POLICY "audit_packages_select" ON "audit_packages";--> statement-breakpoint
CREATE POLICY "audit_packages_select" ON "audit_packages" FOR SELECT USING (project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR ((case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (created_by_actor_id = (SELECT app_actor_id()) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))));--> statement-breakpoint
DROP POLICY "events_select" ON "events";--> statement-breakpoint
CREATE POLICY "events_select" ON "events" FOR SELECT USING ((project_id IS NULL AND organization_id = ANY((SELECT visible_organization_ids())::uuid[])) OR project_id = ANY((SELECT permitted_project_ids('project.cases.read_all'))::uuid[]) OR (((case_id IS NULL AND (type NOT LIKE 'audit\_package.%' OR subject_id IN (SELECT id FROM audit_packages))) OR case_id = ANY((SELECT own_case_ids())::uuid[])) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (SELECT app_is_worker()));
