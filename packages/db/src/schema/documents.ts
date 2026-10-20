import { sql } from "drizzle-orm";
import { bigint, index, integer, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { archivedAt, createdAt, id, searchVector, timestamptz, updatedAt } from "./columns.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

export const documentVersionStatuses = ["received", "processed", "ready", "failed"] as const;
export const renditionKinds = [
  "text",
  "pdf",
  "thumbnail",
  "accessible",
  "embedding",
  "summary",
] as const;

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
  (t) => {
    const c = constraints("files", t);
    return [
      ...c.scoped(),
      c.unique(t.storageKey),
      /** Deduplication is a lookup, not a constraint (docs/data-model.md). */
      c.index(t.organizationId, t.sha256),
    ];
  },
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
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("document_types", t);
    return [...c.scoped(), c.unique(t.organizationId, t.slug)];
  },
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
  (t) => {
    const c = constraints("documents", t);
    return [
      ...c.scoped(),
      c.ref(t.currentVersionId, (): Scoped => documentVersions),
      c.ref(t.documentTypeSlug, () => documentTypes, {
        name: "document_type",
        target: (p) => p.slug,
      }),
    ];
  },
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
    /** When the source reported a change after this Version; set once, never on an upload. */
    sourceChangedAt: timestamptz("source_changed_at"),
    /**
     * Set once, in the update that moves `status` to `ready`. The current Version at an instant is
     * the highest `version_number` whose `ready_at` is at or before it.
     */
    readyAt: timestamptz("ready_at"),
    channel: text("channel").notNull(),
    note: text("note"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("document_versions", t);
    return [
      ...c.scoped(),
      c.ref(t.documentId, (): Scoped => documents),
      c.ref(t.fileId, (): Scoped => files),
      c.oneOf(t.status, documentVersionStatuses),
      c.check("failure_reason", sql`(${t.status} = 'failed') = (${t.failureReason} is not null)`),
      c.check("source_changed", sql`${t.sourceChangedAt} is null or ${t.source} <> 'upload'`),
      c.unique(t.documentId, t.versionNumber),
      c.unique(t.organizationId, t.documentId, t.id),
      c.index(t.fileId),
      // The source watch's candidates: Versions from a provider not yet changed at their source.
      index("document_versions_watched_idx")
        .on(t.id)
        .where(sql`${t.source} <> 'upload' and ${t.sourceChangedAt} is null`),
    ];
  },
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
    /** A text rendition's words for search, the first 200,000 characters (wave 6, slice K2). */
    searchVector: searchVector(sql`left(coalesce(content, ''), 200000)`),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("renditions", t);
    return [
      ...c.scoped(),
      c.ref(t.documentVersionId, (): Scoped => documentVersions),
      c.ref(t.fileId, (): Scoped => files),
      c.oneOf(t.kind, renditionKinds),
      c.check("payload", sql`(${t.fileId} is not null) <> (${t.content} is not null)`),
      c.unique(t.documentVersionId, t.kind),
      c.index(t.fileId),
      // Only a text rendition has words; the others' vectors are empty and never match.
      index("renditions_project_search_idx").using("gin", t.projectId, t.searchVector),
    ];
  },
);

/**
 * An upload reserved before its bytes arrive, so an abandoned one can be found and its object
 * deleted. `id` is the File id in the storage key. `document_id` is null for an emailed upload,
 * whose Document is created when it is attached. Confirmed once; read by its creator only.
 */
export const pendingUploads = pgTable(
  "pending_uploads",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id"),
    documentId: uuid("document_id"),
    storageKey: text("storage_key").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
    confirmedAt: timestamptz("confirmed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("pending_uploads", t);
    return [
      ...c.scoped(),
      c.ref(t.documentId, (): Scoped => documents),
      c.unique(t.storageKey),
      c.index(t.documentId),
      /** The purge deletes every expired row, confirmed or not. */
      c.index(t.expiresAt),
    ];
  },
);
