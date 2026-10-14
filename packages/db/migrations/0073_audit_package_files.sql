-- Evidence bytes in the Audit package (ADR 0017, Evidence bytes first; docs/audit-package.md, Files).
ALTER TABLE "audit_packages" ADD COLUMN "include_file_content" boolean DEFAULT true NOT NULL;
