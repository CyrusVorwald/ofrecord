ALTER TABLE "audit_packages" ADD COLUMN "case_numbers" integer[];--> statement-breakpoint
-- Wave 4, parity fix A1: the case numbers a package holds, written as it becomes ready, so the public
-- check of its hash reads that row alone (docs/security.md, Verifying a package).
DROP TRIGGER audit_packages_frozen_columns ON "audit_packages";--> statement-breakpoint
GRANT UPDATE (status, failure_reason, file_id, package_hash, manifest_hash, generator_version, generated_at, case_numbers) ON "audit_packages" TO ofrecord_app;--> statement-breakpoint
CREATE TRIGGER audit_packages_frozen_columns BEFORE UPDATE ON "audit_packages" FOR EACH ROW EXECUTE FUNCTION guard_frozen_columns('status', 'failure_reason', 'file_id', 'package_hash', 'manifest_hash', 'generator_version', 'generated_at', 'case_numbers');--> statement-breakpoint
