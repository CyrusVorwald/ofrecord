-- The trusted timestamp of each Audit package's hash (wave 5; docs/audit-package.md, The seal), set once as it becomes ready.
ALTER TABLE "audit_packages" ADD COLUMN "timestamped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD COLUMN "timestamp_authority" text;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_timestamp_check" CHECK (("audit_packages"."timestamped_at" is null) = ("audit_packages"."timestamp_authority" is null));--> statement-breakpoint
DROP TRIGGER audit_packages_frozen_columns ON "audit_packages";--> statement-breakpoint
GRANT UPDATE (status, failure_reason, file_id, package_hash, manifest_hash, generator_version, generated_at, case_numbers, signing_key_id, timestamped_at, timestamp_authority) ON "audit_packages" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER audit_packages_frozen_columns BEFORE UPDATE ON "audit_packages" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('status', 'failure_reason', 'file_id', 'package_hash', 'manifest_hash', 'generator_version', 'generated_at', 'case_numbers', 'signing_key_id', 'timestamped_at', 'timestamp_authority');
