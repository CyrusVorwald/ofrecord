import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { cases } from "./cases.ts";
import { createdAt, emptyObject, id, nonEmptySubsetOf, timestamptz, updatedAt } from "./columns.ts";
import { files } from "./documents.ts";
import { constraints, createdByActorId, organizationId } from "./tenancy.ts";

export const auditPackageFormats = ["pdf", "json", "csv"] as const;
export const auditPackageStatuses = ["queued", "ready", "failed"] as const;
export const exportKinds = ["organization", "audit_log", "case_list", "record_list"] as const;
export const exportStatuses = ["queued", "building", "ready", "failed", "expired"] as const;

/**
 * One export of the organization, of its audit log, or of a case list or a records list too long to
 * answer at once (wave 7, SET-X6, SA-3 and RL-1; docs/security.md,
 * Retention): asked for by a person who reads it, built by the worker, ready with its File, size,
 * and SHA-256 until it expires, when its bytes go and the row stays; or failed with a reason. The
 * request, its filters, and its instant never change.
 */
export const exportsTable = pgTable(
  "exports",
  {
    id: id(),
    organizationId: organizationId(),
    kind: text("kind", { enum: exportKinds }).notNull(),
    filters: jsonb("filters").notNull(),
    asOf: timestamptz("as_of").notNull(),
    status: text("status", { enum: exportStatuses }).notNull().default("queued"),
    failureReason: text("failure_reason"),
    counts: jsonb("counts").notNull().default(emptyObject),
    /** What it left out, each `{ what, why }`. */
    leftOut: jsonb("left_out").notNull().default(sql`'[]'::jsonb`),
    fileId: uuid("file_id"),
    sha256: text("sha256"),
    sizeBytes: bigint("size_bytes", { mode: "number" }),
    readyAt: timestamptz("ready_at"),
    expiresAt: timestamptz("expires_at"),
    /** The file's name once built: a list export's names its project, its list, and the day. */
    filename: text("filename"),
    /**
     * What a list export's file was read with, once built (wave 7, second review S1): the projects
     * whose rows it holds, `{ project_ids, all_cases? }`, which its requester must still read.
     */
    readScope: jsonb("read_scope"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("exports", t);
    return [
      ...c.scoped(),
      c.ref(t.fileId, () => files),
      c.oneOf(t.kind, exportKinds),
      c.oneOf(t.status, exportStatuses),
      c.check("filters", sql`jsonb_typeof(${t.filters}) = 'object'`),
      c.check("left_out", sql`jsonb_typeof(${t.leftOut}) = 'array'`),
      c.check("read_scope", sql`${t.readScope} is null or jsonb_typeof(${t.readScope}) = 'object'`),
      c.check("failure_reason", sql`(${t.status} = 'failed') = (${t.failureReason} is not null)`),
      c.check(
        "ready",
        sql`(${t.status} in ('ready', 'expired')) = (${t.fileId} is not null and ${t.sha256} is not null and ${t.readyAt} is not null and ${t.expiresAt} is not null)`,
      ),
      c.sha256(t.sha256),
      c.index(t.organizationId, t.createdAt),
      c.index(t.fileId),
      // One organization export at a time, so a second press waits for the first.
      uniqueIndex("exports_one_organization_unique")
        .on(t.organizationId)
        .where(sql`${t.kind} = 'organization' and ${t.status} in ('queued', 'building')`),
      // One list export in the background at a time per person (wave 7, RL-1).
      uniqueIndex("exports_one_list_per_requester_unique")
        .on(t.organizationId, t.createdByActorId)
        .where(
          sql`${t.kind} in ('case_list', 'record_list') and ${t.status} in ('queued', 'building')`,
        ),
    ];
  },
);

/**
 * One requested Audit package of one Case, or of several Cases of its Project, as of an instant
 * (docs/audit-package.md). Queued, then ready with its File and hashes, or failed with a reason,
 * once. The request never changes.
 */
export const auditPackages = pgTable(
  "audit_packages",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    /** Null for a package of several Cases, which `audit_package_cases` names. */
    caseId: uuid("case_id"),
    /** The flat terms of the `list-cases` filter the package was asked for by, as the package prints them. */
    caseFilter: jsonb("case_filter").$type<unknown[]>(),
    /**
     * The filter's tree, its Attributes by id and a "me" as typed, who "me" was, with its sentence
     * (`AuditFilterTree` in schemas).
     */
    caseFilterTree: jsonb("case_filter_tree").$type<Record<string, unknown>>(),
    asOf: timestamptz("as_of").notNull(),
    formats: text("formats").array().notNull(),
    /** Whether the bytes of the Document Versions cited as Evidence go in the package. */
    includeFileContent: boolean("include_file_content").notNull().default(true),
    status: text("status", { enum: auditPackageStatuses }).notNull().default("queued"),
    failureReason: text("failure_reason"),
    /** The ZIP, once ready. */
    fileId: uuid("file_id"),
    /** SHA-256 of `package.json`; the ZIP's hash is the File's `sha256`. */
    packageHash: text("package_hash"),
    /** SHA-256 of `manifest.json`. */
    manifestHash: text("manifest_hash"),
    generatorVersion: text("generator_version"),
    generatedAt: timestamptz("generated_at"),
    /**
     * The numbers of the Cases it holds, lowest first, written as it becomes ready: what the public
     * check of its hash answers, so that check reads this row alone (docs/security.md).
     */
    caseNumbers: integer("case_numbers").array(),
    /**
     * The fingerprint of the key that sealed it, written as it becomes ready (docs/audit-package.md,
     * The seal); what the public check answers beside the match.
     */
    signingKeyId: text("signing_key_id"),
    /**
     * The trusted timestamp of its package hash (wave 5): the time the authority stated and the
     * authority's host; both null where the profile names none.
     */
    timestampedAt: timestamptz("timestamped_at"),
    timestampAuthority: text("timestamp_authority"),
    /** The organization export it was made for, which it tells once it settles (wave 7, SET-X6). */
    exportId: uuid("export_id"),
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
      c.ref(t.exportId, () => exportsTable),
      c.oneOf(t.status, auditPackageStatuses),
      c.check("formats", nonEmptySubsetOf(t.formats, auditPackageFormats)),
      c.check(
        "case_filter",
        sql`${t.caseFilter} is null or jsonb_typeof(${t.caseFilter}) = 'array'`,
      ),
      c.check(
        "case_filter_tree",
        sql`${t.caseFilterTree} is null or (${t.caseFilter} is not null and jsonb_typeof(${t.caseFilterTree}) = 'object')`,
      ),
      c.check("failure_reason", sql`(${t.status} = 'failed') = (${t.failureReason} is not null)`),
      c.check("file", sql`(${t.status} = 'ready') = (${t.fileId} is not null)`),
      c.check("timestamp", sql`(${t.timestampedAt} is null) = (${t.timestampAuthority} is null)`),
      c.sha256(t.packageHash),
      c.sha256(t.manifestHash),
      c.sha256(t.signingKeyId),
      c.check(
        "result",
        sql`(${t.status} = 'ready' and ${t.packageHash} is not null and ${t.manifestHash} is not null and ${t.generatorVersion} is not null and ${t.generatedAt} is not null) or (${t.status} <> 'ready' and ${t.packageHash} is null and ${t.manifestHash} is null and ${t.generatorVersion} is null and ${t.generatedAt} is null)`,
      ),
      c.index(t.caseId),
      c.index(t.fileId),
      c.index(t.exportId),
      // The public check of a package finds it by its hash (docs/security.md, Verifying a package).
      c.index(t.packageHash),
    ];
  },
);

/** The Cases a package of several names, one row each, in the package's order, which is id order. */
export const auditPackageCases = pgTable(
  "audit_package_cases",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    auditPackageId: uuid("audit_package_id").notNull(),
    caseId: uuid("case_id").notNull(),
    position: integer("position").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("audit_package_cases", t);
    return [
      ...c.scoped(),
      c.ref(t.auditPackageId, () => auditPackages),
      c.ref(t.caseId, () => cases),
      c.unique(t.auditPackageId, t.position),
      c.unique(t.auditPackageId, t.caseId),
      c.index(t.caseId),
    ];
  },
);

/**
 * The archive timestamps of a package's PDF (PAdES B-LTA; docs/audit-package.md, The seal), in
 * order: 0 is the document timestamp the PDF was sealed with, the PDF inside the package and kept
 * as a File of its own too; each later one a
 * renewal, made before the last one's authority certificate ends, stored as a copy of the PDF that
 * begins with the package's own byte for byte and adds the last timestamp's validation data and a
 * new document timestamp. `chain` is that timestamp's certificates, base64 DER, its signer first;
 * `valid_until` when its signer's certificate ends, which the next renewal comes before.
 * Append-only.
 */
export const auditPackageRenewals = pgTable(
  "audit_package_renewals",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    auditPackageId: uuid("audit_package_id").notNull(),
    sequence: integer("sequence").notNull(),
    /**
     * The PDF that ends with this timestamp: for 0, the package's own, kept as a File of its own
     * beside the ZIP, so a renewal reads it alone (service B-4); after, the renewed copy.
     */
    fileId: uuid("file_id").notNull(),
    timestampedAt: timestamptz("timestamped_at").notNull(),
    validUntil: timestamptz("valid_until").notNull(),
    authority: text("authority").notNull(),
    chain: text("chain").array().notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("audit_package_renewals", t);
    return [
      ...c.scoped(),
      c.ref(t.auditPackageId, () => auditPackages),
      c.ref(t.fileId, () => files),
      c.unique(t.auditPackageId, t.sequence),
      c.check("sequence", sql`${t.sequence} >= 0`),
      c.check("chain", sql`cardinality(${t.chain}) > 0`),
      c.index(t.validUntil),
      c.index(t.fileId),
    ];
  },
);
