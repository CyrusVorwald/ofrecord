CREATE TABLE "audit_packages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"as_of" timestamp with time zone NOT NULL,
	"formats" text[] NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"failure_reason" text,
	"file_id" uuid,
	"package_hash" text,
	"manifest_hash" text,
	"generator_version" text,
	"generated_at" timestamp with time zone,
	"generated_by_actor_id" uuid NOT NULL,
	"job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "audit_packages_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "audit_packages_status_check" CHECK ("audit_packages"."status" in ('queued', 'ready', 'failed')),
	CONSTRAINT "audit_packages_formats_check" CHECK (cardinality("audit_packages"."formats") > 0 and "audit_packages"."formats" <@ array['pdf', 'json', 'csv']::text[]),
	CONSTRAINT "audit_packages_failure_reason_check" CHECK (("audit_packages"."status" = 'failed') = ("audit_packages"."failure_reason" is not null)),
	CONSTRAINT "audit_packages_file_check" CHECK (("audit_packages"."status" = 'ready') = ("audit_packages"."file_id" is not null)),
	CONSTRAINT "audit_packages_hash_check" CHECK (("audit_packages"."package_hash" is null or "audit_packages"."package_hash" ~ '^[0-9a-f]{64}$') and ("audit_packages"."manifest_hash" is null or "audit_packages"."manifest_hash" ~ '^[0-9a-f]{64}$')),
	CONSTRAINT "audit_packages_result_check" CHECK (("audit_packages"."status" = 'ready' and "audit_packages"."package_hash" is not null and "audit_packages"."manifest_hash" is not null and "audit_packages"."generator_version" is not null and "audit_packages"."generated_at" is not null) or ("audit_packages"."status" <> 'ready' and "audit_packages"."package_hash" is null and "audit_packages"."manifest_hash" is null and "audit_packages"."generator_version" is null and "audit_packages"."generated_at" is null))
);
--> statement-breakpoint
CREATE TABLE "pending_uploads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"project_id" uuid,
	"document_id" uuid,
	"storage_key" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by_actor_id" uuid NOT NULL,
	CONSTRAINT "pending_uploads_organization_id_id_unique" UNIQUE("organization_id","id"),
	CONSTRAINT "pending_uploads_storage_key_unique" UNIQUE("storage_key")
);
--> statement-breakpoint
ALTER TABLE "renditions" DROP CONSTRAINT "renditions_kind_check";--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN "source_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "document_versions" ADD COLUMN "ready_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_case_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_file_id_fk" FOREIGN KEY ("organization_id","file_id") REFERENCES "public"."files"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_generated_by_actor_id_fk" FOREIGN KEY ("organization_id","generated_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD CONSTRAINT "pending_uploads_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD CONSTRAINT "pending_uploads_created_by_actor_id_fk" FOREIGN KEY ("organization_id","created_by_actor_id") REFERENCES "public"."actors"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD CONSTRAINT "pending_uploads_project_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_uploads" ADD CONSTRAINT "pending_uploads_document_id_fk" FOREIGN KEY ("organization_id","document_id") REFERENCES "public"."documents"("organization_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_packages_case_id_idx" ON "audit_packages" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "audit_packages_file_id_idx" ON "audit_packages" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "pending_uploads_document_id_idx" ON "pending_uploads" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "pending_uploads_expires_at_idx" ON "pending_uploads" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_source_changed_check" CHECK ("document_versions"."source_changed_at" is null or "document_versions"."source" <> 'upload');--> statement-breakpoint
ALTER TABLE "renditions" ADD CONSTRAINT "renditions_kind_check" CHECK ("renditions"."kind" in ('text', 'pdf', 'thumbnail', 'accessible', 'embedding', 'summary'));