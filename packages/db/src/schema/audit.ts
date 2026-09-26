import { sql } from "drizzle-orm";
import { pgTable, text, uuid } from "drizzle-orm/pg-core";
import { cases } from "./cases.ts";
import { createdAt, id, nonEmptySubsetOf, timestamptz, updatedAt } from "./columns.ts";
import { files } from "./documents.ts";
import { constraints, createdByActorId, organizationId } from "./tenancy.ts";

export const auditPackageFormats = ["pdf", "json", "csv"] as const;
export const auditPackageStatuses = ["queued", "ready", "failed"] as const;

/**
 * One requested Audit package of one Case as of an instant (docs/audit-package.md). Queued, then
 * ready with its File and hashes, or failed with a reason, once. The request never changes.
 */
export const auditPackages = pgTable(
  "audit_packages",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    asOf: timestamptz("as_of").notNull(),
    formats: text("formats").array().notNull(),
    status: text("status", { enum: auditPackageStatuses }).notNull().default("queued"),
    failureReason: text("failure_reason"),
    /** The ZIP, once ready. */
    fileId: uuid("file_id"),
    /** SHA-256 of the ZIP. */
    packageHash: text("package_hash"),
    /** SHA-256 of `manifest.json`. */
    manifestHash: text("manifest_hash"),
    generatorVersion: text("generator_version"),
    generatedAt: timestamptz("generated_at"),
    /** The requester; the job generates under its grants. */
    generatedByActorId: uuid("generated_by_actor_id").notNull(),
    /** The job that generates it; not a key, since a completed job may be deleted. */
    jobId: uuid("job_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("audit_packages", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, () => cases),
      c.ref(t.fileId, () => files),
      c.actor(t.generatedByActorId),
      c.oneOf(t.status, auditPackageStatuses),
      c.check("formats", nonEmptySubsetOf(t.formats, auditPackageFormats)),
      c.check("failure_reason", sql`(${t.status} = 'failed') = (${t.failureReason} is not null)`),
      c.check("file", sql`(${t.status} = 'ready') = (${t.fileId} is not null)`),
      c.check(
        "hash",
        sql`(${t.packageHash} is null or ${t.packageHash} ~ '^[0-9a-f]{64}$') and (${t.manifestHash} is null or ${t.manifestHash} ~ '^[0-9a-f]{64}$')`,
      ),
      c.check(
        "result",
        sql`(${t.status} = 'ready' and ${t.packageHash} is not null and ${t.manifestHash} is not null and ${t.generatorVersion} is not null and ${t.generatedAt} is not null) or (${t.status} <> 'ready' and ${t.packageHash} is null and ${t.manifestHash} is null and ${t.generatorVersion} is null and ${t.generatedAt} is null)`,
      ),
      c.index(t.caseId),
      c.index(t.fileId),
    ];
  },
);
