-- A package's archive timestamps (PAdES B-LTA renewals; wave 5 fix phase; docs/audit-package.md, The seal).
-- Policies rendered by `pnpm --filter @ofrecord/db render audit_package_renewals files`; a renewed copy's File
-- is visible with its row, as a package's is.
CREATE TABLE "audit_package_renewals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"audit_package_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"file_id" uuid,
	"timestamped_at" timestamp with time zone NOT NULL,
	"valid_until" timestamp with time zone NOT NULL,
	"authority" text NOT NULL,
	"chain" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "audit_package_renewals_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "audit_package_renewals_audit_package_id_sequence_unique" UNIQUE("audit_package_id","sequence"),
	CONSTRAINT "audit_package_renewals_sequence_check" CHECK ("audit_package_renewals"."sequence" >= 0 and ("audit_package_renewals"."sequence" = 0) = ("audit_package_renewals"."file_id" is null)),
	CONSTRAINT "audit_package_renewals_chain_check" CHECK (cardinality("audit_package_renewals"."chain") > 0)
);
--> statement-breakpoint
ALTER TABLE "audit_package_renewals" ADD CONSTRAINT "audit_package_renewals_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_renewals" ADD CONSTRAINT "audit_package_renewals_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_renewals" ADD CONSTRAINT "audit_package_renewals_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_renewals" ADD CONSTRAINT "audit_package_renewals_audit_package_id_fk" FOREIGN KEY ("organization_id","audit_package_id") REFERENCES "public"."audit_packages"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_package_renewals" ADD CONSTRAINT "audit_package_renewals_file_id_fk" FOREIGN KEY ("organization_id","file_id") REFERENCES "public"."files"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_package_renewals_valid_until_idx" ON "audit_package_renewals" USING btree ("valid_until");--> statement-breakpoint
CREATE INDEX "audit_package_renewals_file_id_idx" ON "audit_package_renewals" USING btree ("file_id");--> statement-breakpoint
ALTER TABLE "audit_package_renewals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_package_renewals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "audit_package_renewals_select" ON "audit_package_renewals" FOR SELECT USING ((audit_package_id IN (SELECT id FROM audit_packages) AND (project_id = ANY((SELECT visible_project_ids())::uuid[]))) OR (SELECT app_is_worker()));--> statement-breakpoint
CREATE POLICY "audit_package_renewals_insert" ON "audit_package_renewals" FOR INSERT WITH CHECK (project_id = ANY((SELECT visible_project_ids())::uuid[]));--> statement-breakpoint
GRANT SELECT, INSERT ON "audit_package_renewals" TO ofrecord_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "audit_package_renewals" FROM ofrecord_app;--> statement-breakpoint
DROP POLICY "files_select" ON "files";--> statement-breakpoint
CREATE POLICY "files_select" ON "files" FOR SELECT USING (organization_id = (SELECT session_organization_id()) AND (created_by_actor_id = (SELECT app_actor_id()) OR id IN (SELECT file_id FROM document_versions) OR id IN (SELECT file_id FROM renditions WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM audit_packages WHERE file_id IS NOT NULL) OR id IN (SELECT file_id FROM audit_package_renewals WHERE file_id IS NOT NULL)));--> statement-breakpoint
