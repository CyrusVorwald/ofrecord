import { uuidv7 } from "@ofrecord/db/ids";
import { renditionKinds } from "@ofrecord/db/schema";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { invalid, notFound } from "../errors.ts";
import { nullableProject, queryBoolean, slug } from "../inputs.ts";
import { page, pagedRows, pageInput } from "../pagination.ts";
import { defineOperation, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one, type Tx } from "../session/index.ts";
import { nextVersionNumber } from "../versions.ts";
import {
  confirmPendingUpload,
  FileInfo,
  MAX_UPLOAD_BYTES,
  recordUpload,
  requireNotArchived,
  reservePendingUpload,
  signedFile,
  storeFile,
  UPLOAD_TTL_SECONDS,
} from "./files.ts";
import { processVersion } from "./processing.ts";
import { scheduleSourceCheck } from "./source-check.ts";
import { sourceNamed, translateSource } from "./sources.ts";

/**
 * The document operations (docs/documents.md): document types, Documents, and their Versions. A
 * Version arrives by upload (a signed URL, then confirm) or from a source provider (one exact
 * external version), is `received` once its bytes and hash are recorded, and moves on to
 * processing.
 */
export const DocumentTypeRow = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  archived_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const DocumentRow = z.object({
  id: z.string(),
  project_id: z.string().nullable(),
  document_type_slug: z.string(),
  name: z.string(),
  current_version_id: z.string().nullable(),
  archived_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  created_by_actor_id: z.string(),
});

export const DocumentVersionRow = z.object({
  id: z.string(),
  document_id: z.string(),
  version_number: z.number(),
  file_id: z.string(),
  status: z.enum(["received", "processed", "ready", "failed"]),
  failure_reason: z.string().nullable(),
  source: z.string(),
  source_item_id: z.string().nullable(),
  source_version: z.string().nullable(),
  source_account: z.string().nullable(),
  /** When a poll found the item changed at its source; the Version is then stale where bound. */
  source_changed_at: z.string().nullable(),
  /** When the Version became ready; the current Version at an instant is the newest ready by then. */
  ready_at: z.string().nullable(),
  channel: z.string(),
  note: z.string().nullable(),
  created_at: z.string(),
  created_by_actor_id: z.string(),
});

const typeColumns = sql`id, slug, name, archived_at, created_at, updated_at`;
const documentColumns = sql`id, project_id, document_type_slug, name, current_version_id, archived_at, created_at, updated_at, created_by_actor_id`;
const versionColumns = sql`id, document_id, version_number, file_id, status, failure_reason, source, source_item_id, source_version, source_account, source_changed_at, ready_at, channel, note, created_at, created_by_actor_id`;

export async function loadDocument(tx: Tx, id: string) {
  const d = await one<z.input<typeof DocumentRow>>(
    tx,
    sql`SELECT ${documentColumns} FROM documents WHERE id = ${id}`,
  );
  if (!d) throw notFound("That document was not found.");
  return d;
}

export async function loadVersion(tx: Tx, id: string) {
  const v = await one<z.input<typeof DocumentVersionRow>>(
    tx,
    sql`SELECT ${versionColumns} FROM document_versions WHERE id = ${id}`,
  );
  if (!v) throw notFound("That document version was not found.");
  return v;
}

/** Inserts a `received` Version, moves it to `processed`, and enqueues its processing. */
export async function insertVersion(
  ctx: OperationContext,
  document: z.input<typeof DocumentRow>,
  input: {
    fileId: string;
    source: string;
    sourceItemId?: string;
    sourceVersion?: string;
    sourceAccount?: string;
    note?: string;
  },
) {
  // The pointer moves when processing finishes, not here (docs/documents.md, processing states).
  const versionNumber = await nextVersionNumber(
    ctx.tx,
    { table: sql`documents`, id: document.id },
    { table: sql`document_versions`, parentColumn: sql`document_id` },
  );
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO document_versions (id, organization_id, project_id, document_id, version_number, file_id, status, source, source_item_id, source_version, source_account, channel, note, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${document.project_id}, ${document.id}, ${versionNumber}, ${input.fileId}, 'received', ${input.source},
                ${input.sourceItemId ?? null}, ${input.sourceVersion ?? null}, ${input.sourceAccount ?? null}, ${ctx.channel}, ${input.note ?? null}, ${ctx.actor.id})`,
  );
  // Phase 1 document types accept every content type; processing is the worker's.
  await ctx.tx.execute(sql`UPDATE document_versions SET status = 'processed' WHERE id = ${id}`);
  await processVersion.enqueue(ctx.tx, scopeOf(ctx), {
    document_version_id: id,
    document_id: document.id,
  });
  return loadVersion(ctx.tx, id);
}

async function insertDocumentType(
  ctx: OperationContext,
  input: { slug: string; name: string },
): Promise<string> {
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO document_types (id, organization_id, slug, name, created_by_actor_id) VALUES (${id}, ${ctx.session.organizationId}, ${input.slug}, ${input.name}, ${ctx.actor.id})`,
  );
  return id;
}

/** The document type with a slug, created when the Organization has none; answers its slug. */
export async function ensureDocumentType(
  ctx: OperationContext,
  input: { slug: string; name: string },
): Promise<string> {
  const existing = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM document_types WHERE slug = ${input.slug}`,
  );
  if (!existing) await insertDocumentType(ctx, input);
  return input.slug;
}

/** Inserts a Document of a type that is not archived; refuses a type the Organization lacks. */
export async function insertDocument(
  ctx: OperationContext,
  input: { projectId: string | null; documentTypeSlug: string; name: string },
) {
  const type = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM document_types WHERE slug = ${input.documentTypeSlug} AND archived_at IS NULL`,
  );
  if (!type) throw invalid("There is no document type by that name.");
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO documents (id, organization_id, project_id, document_type_slug, name, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${input.projectId}, ${input.documentTypeSlug}, ${input.name}, ${ctx.actor.id})`,
  );
  return loadDocument(ctx.tx, id);
}

export const listDocumentTypes = defineOperation({
  name: "list-document-types",
  group: "documents",
  kind: "read",
  scope: "organization",
  tier: 1,
  method: "GET",
  path: "/document-types",
  input: z.object(pageInput),
  output: page(DocumentTypeRow),
  permissions: [],
  phase: 1,
  description: "The document types of the organization.",
  async handler(ctx, input) {
    return pagedRows<z.input<typeof DocumentTypeRow>>(
      ctx.tx,
      input,
      sql`id`,
      (p) => sql`SELECT ${typeColumns} FROM document_types WHERE ${p.after} ${p.tail}`,
    );
  },
});

export const createDocumentType = defineOperation({
  name: "create-document-type",
  group: "documents",
  kind: "write",
  scope: "organization",
  tier: 2,
  method: "POST",
  path: "/document-types",
  input: z.object({ slug, name: z.string().min(1) }),
  output: DocumentTypeRow,
  status: 201,
  permissions: ["org.definitions.manage"],
  confirmation: "Create the document type {name}.",
  phase: 1,
  description: "Creates a document type that requirements can name.",
  async handler(ctx, input) {
    const id = await insertDocumentType(ctx, input);
    return exactlyOne<z.input<typeof DocumentTypeRow>>(
      ctx.tx,
      sql`SELECT ${typeColumns} FROM document_types WHERE id = ${id}`,
      "document type",
    );
  },
});

export const listDocuments = defineOperation({
  name: "list-documents",
  group: "documents",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/documents",
  input: z.object({
    project_id: nullableProject,
    document_type_slug: z.string().optional(),
    include_archived: queryBoolean,
    ...pageInput,
  }),
  output: page(DocumentRow),
  permissions: ["project.read"],
  phase: 1,
  description: "The documents the caller can see.",
  async handler(ctx, input) {
    return pagedRows<z.input<typeof DocumentRow>>(
      ctx.tx,
      input,
      sql`id`,
      (p) => sql`SELECT ${documentColumns} FROM documents
           WHERE (${input.project_id ?? null}::uuid IS NULL OR project_id IS NULL OR project_id = ${input.project_id ?? null}::uuid)
             AND (${input.document_type_slug ?? null}::text IS NULL OR document_type_slug = ${input.document_type_slug ?? null}::text)
             AND (${input.include_archived ?? false}::boolean OR archived_at IS NULL)
             AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})
             AND ${p.after} ${p.tail}`,
    );
  },
});

export const getDocument = defineOperation({
  name: "get-document",
  group: "documents",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/documents/{document_id}",
  input: z.object({ document_id: z.string() }),
  output: z.object({ document: DocumentRow, current_version: DocumentVersionRow.nullable() }),
  permissions: ["project.read"],
  phase: 1,
  description: "One document with its current version.",
  async handler(ctx, input) {
    const document = await loadDocument(ctx.tx, input.document_id);
    ctx.permissions.requireOn(document.project_id, "read");
    const current_version = document.current_version_id
      ? await loadVersion(ctx.tx, document.current_version_id)
      : null;
    return { document, current_version };
  },
});

export const createDocument = defineOperation({
  name: "create-document",
  group: "documents",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "POST",
  path: "/documents",
  input: z.object({
    project_id: nullableProject,
    document_type_slug: z.string(),
    name: z.string().min(1),
  }),
  output: DocumentRow,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Create the document {name}.",
  phase: 1,
  description: "Creates a document; its content arrives as versions.",
  async handler(ctx, input) {
    const projectId = input.project_id ?? null;
    ctx.permissions.requireOn(projectId, "write");
    return insertDocument(ctx, {
      projectId,
      documentTypeSlug: input.document_type_slug,
      name: input.name,
    });
  },
});

export const updateDocument = defineOperation({
  name: "update-document",
  group: "documents",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "PATCH",
  path: "/documents/{document_id}",
  input: z.object({ document_id: z.string(), name: z.string().min(1) }),
  output: DocumentRow,
  permissions: ["project.write"],
  confirmation: "Rename the document to {name}.",
  phase: 1,
  description: "Renames a document.",
  async handler(ctx, input) {
    const document = await loadDocument(ctx.tx, input.document_id);
    ctx.permissions.requireOn(document.project_id, "write");
    await ctx.tx.execute(sql`UPDATE documents SET name = ${input.name} WHERE id = ${document.id}`);
    return loadDocument(ctx.tx, document.id);
  },
});

export const archiveDocument = defineOperation({
  name: "archive-document",
  group: "documents",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "POST",
  path: "/documents/{document_id}/archive",
  input: z.object({ document_id: z.string() }),
  output: DocumentRow,
  permissions: ["project.write"],
  confirmation:
    "Archive the document. It can no longer be added as evidence; existing evidence stays.",
  destructive: true,
  phase: 1,
  description: "Archives a document: hidden from new bindings and nothing else.",
  async handler(ctx, input) {
    const document = await loadDocument(ctx.tx, input.document_id);
    ctx.permissions.requireOn(document.project_id, "write");
    await ctx.tx.execute(
      sql`UPDATE documents SET archived_at = ${ctx.now} WHERE id = ${document.id} AND archived_at IS NULL`,
    );
    return loadDocument(ctx.tx, document.id);
  },
});

export const listDocumentVersions = defineOperation({
  name: "list-document-versions",
  group: "documents",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/documents/{document_id}/versions",
  input: z.object({ document_id: z.string(), ...pageInput }),
  output: page(DocumentVersionRow),
  permissions: ["project.read"],
  phase: 1,
  description: "Every version of a document.",
  async handler(ctx, input) {
    const document = await loadDocument(ctx.tx, input.document_id);
    ctx.permissions.requireOn(document.project_id, "read");
    return pagedRows<z.input<typeof DocumentVersionRow>>(
      ctx.tx,
      input,
      sql`id`,
      (p) =>
        sql`SELECT ${versionColumns} FROM document_versions WHERE document_id = ${document.id} AND ${p.after} ${p.tail}`,
    );
  },
});

export const getDocumentVersion = defineOperation({
  name: "get-document-version",
  group: "documents",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/document-versions/{document_version_id}",
  input: z.object({ document_version_id: z.string() }),
  output: z.object({ version: DocumentVersionRow, file: FileInfo, download_url: z.string() }),
  permissions: ["project.read"],
  phase: 1,
  description: "One document version with its file and a signed download link.",
  async handler(ctx, input) {
    const version = await loadVersion(ctx.tx, input.document_version_id);
    const document = await loadDocument(ctx.tx, version.document_id);
    ctx.permissions.requireOn(document.project_id, "read");
    const signed = await signedFile(ctx, version.file_id);
    if (!signed) throw notFound("That document version was not found.");
    return { version, file: signed.file, download_url: signed.url };
  },
});

export const createDocumentVersion = defineOperation({
  name: "create-document-version",
  group: "documents",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "POST",
  path: "/documents/{document_id}/versions",
  input: z.object({
    document_id: z.string(),
    content_type: z.string().min(1),
    size_bytes: z.number().int().min(1).max(MAX_UPLOAD_BYTES),
  }),
  output: z.object({
    file_id: z.string(),
    upload: z.object({
      url: z.string(),
      method: z.literal("PUT"),
      headers: z.record(z.string(), z.string()),
      expires_at: z.string(),
    }),
  }),
  status: 201,
  permissions: ["project.write"],
  confirmation: "Add a new version to the document.",
  errors: ["document-archived"],
  phase: 1,
  description:
    "Starts a new version by upload: answers a signed upload link; confirm the upload to create the version. An upload never confirmed is removed an hour after its link expires.",
  async handler(ctx, input) {
    const document = await loadDocument(ctx.tx, input.document_id);
    ctx.permissions.requireOn(document.project_id, "write");
    requireNotArchived(document);
    const reserved = await reservePendingUpload(ctx, {
      documentId: document.id,
      projectId: document.project_id,
      contentType: input.content_type,
      sizeBytes: input.size_bytes,
    });
    const upload = await ctx.ports.storage.signedUploadUrl({
      key: reserved.key,
      contentType: input.content_type,
      maxSizeBytes: input.size_bytes,
      ttlSeconds: UPLOAD_TTL_SECONDS,
    });
    return {
      file_id: reserved.id,
      upload: {
        url: upload.url,
        method: upload.method,
        headers: upload.headers,
        expires_at: upload.expiresAt.toISOString(),
      },
    };
  },
});

export const confirmDocumentVersion = defineOperation({
  name: "confirm-document-version",
  group: "documents",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "POST",
  path: "/documents/{document_id}/versions/confirm",
  input: z.object({
    document_id: z.string(),
    file_id: z.string(),
    original_name: z.string().min(1),
    note: z.string().optional(),
  }),
  output: DocumentVersionRow,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Record the uploaded file as a new version of the document.",
  errors: ["upload-missing", "upload-confirmed", "document-archived"],
  phase: 1,
  description:
    "Confirms your own upload once: reads the stored bytes back, records their hash and size, and creates the version.",
  async handler(ctx, input) {
    const document = await loadDocument(ctx.tx, input.document_id);
    ctx.permissions.requireOn(document.project_id, "write");
    requireNotArchived(document);
    const { key } = await confirmPendingUpload(ctx, {
      fileId: input.file_id,
      documentId: document.id,
    });
    const fileId = await recordUpload(ctx, {
      fileId: input.file_id,
      key,
      originalName: input.original_name,
    });
    return insertVersion(ctx, document, {
      fileId,
      source: "upload",
      ...(input.note ? { note: input.note } : {}),
    });
  },
});

export const listSourceItems = defineOperation({
  name: "list-source-items",
  group: "documents",
  kind: "read",
  scope: "organization",
  tier: 1,
  method: "GET",
  path: "/document-sources/{provider}/items",
  input: z.object({
    provider: z.string(),
    parent_id: z.string().optional(),
    cursor: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  }),
  output: z.object({
    items: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        kind: z.enum(["file", "folder"]),
        version: z.string().optional(),
        content_type: z.string().optional(),
        size_bytes: z.number().optional(),
        modified_at: z.string().optional(),
      }),
    ),
    next_cursor: z.string().nullable(),
  }),
  permissions: [],
  phase: 1,
  description: "The items a member may see in a document source.",
  async handler(ctx, input) {
    const source = sourceNamed(ctx, input.provider);
    try {
      const listing = await source.list({
        account: ctx.actor.id,
        ...(input.parent_id ? { parentId: input.parent_id } : {}),
        ...(input.cursor ? { cursor: input.cursor } : {}),
        ...(input.limit ? { limit: input.limit } : {}),
      });
      return {
        items: listing.items.map((i) => ({
          id: i.id,
          name: i.name,
          kind: i.kind,
          ...(i.version ? { version: i.version } : {}),
          ...(i.contentType ? { content_type: i.contentType } : {}),
          ...(i.sizeBytes !== undefined ? { size_bytes: i.sizeBytes } : {}),
          ...(i.modifiedAt ? { modified_at: i.modifiedAt.toISOString() } : {}),
        })),
        next_cursor: listing.nextCursor ?? null,
      };
    } catch (error) {
      throw translateSource(error);
    }
  },
});

export const importSourceItem = defineOperation({
  name: "import-source-item",
  group: "documents",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "POST",
  path: "/documents/{document_id}/versions/import",
  input: z.object({
    document_id: z.string(),
    provider: z.string(),
    item_id: z.string(),
    version: z.string(),
    note: z.string().optional(),
  }),
  output: DocumentVersionRow,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Import this exact version from {provider} as a new version of the document.",
  errors: ["source-changed", "source-missing", "document-archived"],
  phase: 1,
  description: "Creates a version from one exact external version, recording where it came from.",
  async handler(ctx, input) {
    const document = await loadDocument(ctx.tx, input.document_id);
    ctx.permissions.requireOn(document.project_id, "write");
    requireNotArchived(document);
    const source = sourceNamed(ctx, input.provider);
    let fetched: Awaited<ReturnType<typeof source.fetch>>;
    try {
      fetched = await source.fetch({
        account: ctx.actor.id,
        itemId: input.item_id,
        version: input.version,
      });
    } catch (error) {
      throw translateSource(error);
    }
    // Streamed to storage and hashed from the stored object, so the file is never held in memory.
    const recorded = await storeFile(ctx, fetched.body, {
      contentType: fetched.contentType,
      originalName: fetched.name,
    });
    // Where a provider sends no notifications, the item is polled for changes while it is bound.
    await scheduleSourceCheck(ctx.tx, scopeOf(ctx));
    return insertVersion(ctx, document, {
      fileId: recorded.id,
      source: source.provider,
      sourceItemId: input.item_id,
      sourceVersion: fetched.version,
      sourceAccount: fetched.account,
      ...(input.note ? { note: input.note } : {}),
    });
  },
});

export const RenditionInfo = z.object({
  id: z.string(),
  kind: z.enum(renditionKinds),
  created_at: z.string(),
});

export const getRendition = defineOperation({
  name: "get-rendition",
  group: "documents",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/document-versions/{document_version_id}/renditions/{kind}",
  input: z.object({ document_version_id: z.string(), kind: z.enum(renditionKinds) }),
  output: z.object({
    rendition: RenditionInfo,
    /** The text itself, for a text Rendition. */
    content: z.string().nullable(),
    /** A signed link valid five minutes, for a Rendition stored as a file. */
    download_url: z.string().nullable(),
  }),
  permissions: ["project.read"],
  phase: 1,
  description:
    "One derived form of a document version, such as its extracted text. Never authoritative; the version is.",
  async handler(ctx, input) {
    const version = await loadVersion(ctx.tx, input.document_version_id);
    const document = await loadDocument(ctx.tx, version.document_id);
    ctx.permissions.requireOn(document.project_id, "read");
    const rendition = await one<{
      id: string;
      kind: (typeof renditionKinds)[number];
      // A Date at run time; the output's serializer writes it as a string.
      created_at: string;
      content: string | null;
      file_id: string | null;
    }>(
      ctx.tx,
      sql`SELECT r.id, r.kind, r.created_at, r.content, r.file_id
            FROM renditions r
           WHERE r.document_version_id = ${version.id} AND r.kind = ${input.kind}`,
    );
    if (!rendition) throw notFound("That version has no rendition of that kind.");
    const download_url = rendition.file_id
      ? ((await signedFile(ctx, rendition.file_id))?.url ?? null)
      : null;
    return {
      rendition: { id: rendition.id, kind: rendition.kind, created_at: rendition.created_at },
      content: rendition.content,
      download_url,
    };
  },
});

export const documentOperations = [
  listDocumentTypes,
  createDocumentType,
  listDocuments,
  getDocument,
  createDocument,
  updateDocument,
  archiveDocument,
  listDocumentVersions,
  getDocumentVersion,
  createDocumentVersion,
  confirmDocumentVersion,
  getRendition,
  listSourceItems,
  importSourceItem,
];
