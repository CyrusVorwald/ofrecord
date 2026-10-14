-- The key that sealed each Audit package (docs/audit-package.md, The seal), set once as it becomes ready.
ALTER TABLE "audit_packages" DROP CONSTRAINT "audit_packages_hash_check";--> statement-breakpoint
ALTER TABLE "audit_packages" ADD COLUMN "signing_key_id" text;--> statement-breakpoint
ALTER TABLE "audit_packages" ADD CONSTRAINT "audit_packages_hash_check" CHECK (("audit_packages"."package_hash" is null or "audit_packages"."package_hash" ~ '^[0-9a-f]{64}$') and ("audit_packages"."manifest_hash" is null or "audit_packages"."manifest_hash" ~ '^[0-9a-f]{64}$') and ("audit_packages"."signing_key_id" is null or "audit_packages"."signing_key_id" ~ '^[0-9a-f]{64}$'));--> statement-breakpoint
DROP TRIGGER audit_packages_frozen_columns ON "audit_packages";--> statement-breakpoint
GRANT UPDATE (status, failure_reason, file_id, package_hash, manifest_hash, generator_version, generated_at, case_numbers, signing_key_id) ON "audit_packages" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER audit_packages_frozen_columns BEFORE UPDATE ON "audit_packages" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('status', 'failure_reason', 'file_id', 'package_hash', 'manifest_hash', 'generator_version', 'generated_at', 'case_numbers', 'signing_key_id');
