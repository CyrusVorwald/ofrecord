import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { archivedAt, createdAt, id, oneOf, updatedAt } from "./columns.ts";
import {
  createdBy,
  createdByActorId,
  organizationId,
  orgKey,
  orgRef,
  projectScope,
  type Scoped,
} from "./tenancy.ts";

export const documentVersionStatuses = ["received", "processed", "ready", "failed"] as const;
export const renditionKinds = ["text"] as const;

export const files = pgTable(
  "files",
  {
    id: id(),
    organizationId: organizationId(),
    storageKey: text("storage_key").notNull(),
    sha256: text("sha256").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    contentType: text("content_type").notNull(),
    originalName: text("original_name").notNull(),
    channel: text("channel").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("files", t),
    createdBy("files", t),
    unique("files_storage_key_unique").on(t.storageKey),
    /** Deduplication is a lookup, not a constraint (docs/data-model.md). */
    index("files_organization_id_sha256_idx").on(t.organizationId, t.sha256),
  ],
);

export const documentTypes = pgTable(
  "document_types",
  {
    id: id(),
    organizationId: organizationId(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("document_types", t),
    createdBy("document_types", t),
    unique("document_types_organization_id_slug_unique").on(t.organizationId, t.slug),
  ],
);

export const documents = pgTable(
  "documents",
  {
    id: id(),
    organizationId: organizationId(),
    /** Null means Organization-level. */
    projectId: uuid("project_id"),
    documentTypeSlug: text("document_type_slug").notNull(),
    name: text("name").notNull(),
    /** Moves only when a Version reaches `ready`. */
    currentVersionId: uuid("current_version_id"),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("documents", t),
    createdBy("documents", t),
    projectScope("documents", t),
    orgRef(
      "documents",
      t,
      t.currentVersionId,
      (): Scoped => documentVersions,
      "current_version_id",
    ),
    foreignKey({
      name: "documents_document_type_fk",
      columns: [t.organizationId, t.documentTypeSlug],
      foreignColumns: [documentTypes.organizationId, documentTypes.slug],
    }),
  ],
);

export const documentVersions = pgTable(
  "document_versions",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id"),
    documentId: uuid("document_id").notNull(),
    versionNumber: integer("version_number").notNull(),
    fileId: uuid("file_id").notNull(),
    status: text("status", { enum: documentVersionStatuses }).notNull().default("received"),
    failureReason: text("failure_reason"),
    /** `upload`, or the source provider. */
    source: text("source").notNull(),
    sourceItemId: text("source_item_id"),
    sourceVersion: text("source_version"),
    sourceAccount: text("source_account"),
    channel: text("channel").notNull(),
    note: text("note"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("document_versions", t),
    createdBy("document_versions", t),
    projectScope("document_versions", t),
    orgRef("document_versions", t, t.documentId, (): Scoped => documents, "document_id"),
    orgRef("document_versions", t, t.fileId, (): Scoped => files, "file_id"),
    check("document_versions_status_check", oneOf(t.status, documentVersionStatuses)),
    check(
      "document_versions_failure_reason_check",
      sql`(${t.status} = 'failed') = (${t.failureReason} is not null)`,
    ),
    unique("document_versions_document_id_version_number_unique").on(t.documentId, t.versionNumber),
    index("document_versions_file_id_idx").on(t.fileId),
  ],
);

export const renditions = pgTable(
  "renditions",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id"),
    documentVersionId: uuid("document_version_id").notNull(),
    kind: text("kind", { enum: renditionKinds }).notNull(),
    fileId: uuid("file_id"),
    content: text("content"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("renditions", t),
    createdBy("renditions", t),
    projectScope("renditions", t),
    orgRef(
      "renditions",
      t,
      t.documentVersionId,
      (): Scoped => documentVersions,
      "document_version_id",
    ),
    orgRef("renditions", t, t.fileId, (): Scoped => files, "file_id"),
    check("renditions_kind_check", oneOf(t.kind, renditionKinds)),
    check("renditions_payload_check", sql`(${t.fileId} is not null) <> (${t.content} is not null)`),
    unique("renditions_document_version_id_kind_unique").on(t.documentVersionId, t.kind),
    index("renditions_file_id_idx").on(t.fileId),
  ],
);
