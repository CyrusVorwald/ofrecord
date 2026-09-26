import { createHash } from "node:crypto";
import { uuidv7 } from "@ofrecord/db/ids";
import { renditionKinds } from "@ofrecord/db/schema";
import { type ExtractedText, isPortError, type StoragePort } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { invalid, notFound, refused, ServiceError } from "../errors.ts";
import { emitEvents } from "../events.ts";
import { nullableProject, queryBoolean, slug } from "../inputs.ts";
import { enqueue } from "../jobs/queue.ts";
import { page, pagedRows, pageInput } from "../pagination.ts";
import { defineOperation, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one, rows, type Tx } from "../session/index.ts";
import { nextVersionNumber } from "../versions.ts";
import { scheduleSourceCheck, staleEvent } from "./source-check.ts";

/**
 * Documents, Versions, Files, document types, and sources (docs/documents.md). A Version arrives
 * by upload (a signed URL, then confirm) or from a source provider (one exact external version),
 * is `received` once its bytes and hash are recorded, `processed` once its content type is
 * accepted and processing is requested, and `ready` when the processing job has extracted its
 * text, or `failed` when the job ran out of attempts. An upload is a `pending_uploads` row from the
 * signed URL until it is confirmed, so the worker can remove one that never was.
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

export const FileInfo = z.object({
  id: z.string(),
  sha256: z.string(),
  size_bytes: z.number(),
  content_type: z.string(),
  original_name: z.string(),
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
export const UPLOAD_TTL_SECONDS = 15 * 60;
/** A reserved upload outlives its signed URL by this much, so a slow confirm still finds it. */
export const UPLOAD_ROW_GRACE_SECONDS = 60 * 60;
export const DOWNLOAD_TTL_SECONDS = 5 * 60;
export const MAX_UPLOAD_BYTES = 256 * 1024 * 1024;
export const PROCESS_VERSION_JOB = "process-document-version";
/** What a Version that could not be processed says, on the Version and to its uploader. */
export const PROCESSING_FAILED_REASON =
  "The file could not be processed. Add it again as a new version.";
/** How many abandoned uploads one maintenance pass removes. */
export const UPLOAD_PURGE_LIMIT = 500;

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

export async function sha256Of(
  stream: ReadableStream<Uint8Array>,
): Promise<{ sha256: string; size: number }> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of stream) {
    hash.update(chunk);
    size += chunk.byteLength;
  }
  return { sha256: hash.digest("hex"), size };
}

/**
 * Records a File for stored bytes, reusing a File the session can see with the same hash within the
 * Organization (docs/data-model.md: deduplication is a lookup, never a constraint).
 */
export async function recordFile(
  ctx: OperationContext,
  input: {
    fileId: string;
    key: string;
    sha256: string;
    size: number;
    contentType: string;
    originalName: string;
  },
): Promise<string> {
  const existing = await one<{ id: string; storage_key: string }>(
    ctx.tx,
    sql`SELECT id, storage_key FROM files WHERE sha256 = ${input.sha256} ORDER BY id LIMIT 1`,
  );
  if (existing) {
    // The duplicate bytes go once the transaction holds; a rollback keeps them for the retry.
    if (existing.storage_key !== input.key)
      ctx.afterCommit(() => ctx.ports.storage.delete(input.key));
    return existing.id;
  }
  await ctx.tx.execute(
    sql`INSERT INTO files (id, organization_id, storage_key, sha256, size_bytes, content_type, original_name, channel, created_by_actor_id)
        VALUES (${input.fileId}, ${ctx.session.organizationId}, ${input.key}, ${input.sha256}, ${input.size}, ${input.contentType}, ${input.originalName}, ${ctx.channel}, ${ctx.actor.id})`,
  );
  return input.fileId;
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
  await enqueue(ctx.tx, scopeOf(ctx), {
    kind: PROCESS_VERSION_JOB,
    payload: { document_version_id: id, document_id: document.id },
    key: `${PROCESS_VERSION_JOB}:${id}`,
  });
  return loadVersion(ctx.tx, id);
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

/**
 * Reserves an upload before its bytes arrive (docs/documents.md, Processing: abandoned uploads are
 * cleaned up by a job). The row's id is the File id in the storage key; `documentId` is null for
 * an emailed upload, whose Document is created when it is attached.
 */
export async function reservePendingUpload(
  ctx: OperationContext,
  input: {
    documentId: string | null;
    projectId: string | null;
    contentType: string;
    sizeBytes: number;
    expiresAt: Date;
  },
): Promise<{ id: string; key: string }> {
  const id = uuidv7();
  const key = `${ctx.session.organizationId}/${id}`;
  await ctx.tx.execute(
    sql`INSERT INTO pending_uploads (id, organization_id, project_id, document_id, storage_key, content_type, size_bytes, expires_at, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${input.projectId}, ${input.documentId}, ${key}, ${input.contentType}, ${input.sizeBytes}, ${input.expiresAt}, ${ctx.actor.id})`,
  );
  return { id, key };
}

/**
 * Marks the caller's own reserved upload confirmed, under its row lock, and answers its storage
 * key. Only its creator sees the row, so another person's upload is missing, as is one for another
 * Document, and so is an expired one: the worker's purge is about to remove it, and its bytes with
 * it. The lock is what keeps the purge from treating a confirmed upload as abandoned: a purge that
 * reaches the row waits for this transaction and then sees it confirmed. Expiry is judged by the
 * clock that set `expires_at`; the purge judges it by the database's, an hour of grace later than
 * the signed URL, which covers any skew between the two.
 */
export async function confirmPendingUpload(
  ctx: OperationContext,
  input: { fileId: string; documentId: string | null },
): Promise<{ key: string }> {
  const row = await one<{
    id: string;
    document_id: string | null;
    storage_key: string;
    confirmed_at: Date | null;
  }>(
    ctx.tx,
    sql`SELECT id, document_id, storage_key, confirmed_at FROM pending_uploads
         WHERE id = ${input.fileId} AND expires_at > ${ctx.now} FOR UPDATE`,
  );
  if (!row || row.document_id !== input.documentId) {
    throw refused({
      code: "upload-missing",
      message: "That upload was not found. Start the upload again.",
    });
  }
  if (row.confirmed_at) {
    throw refused({ code: "upload-confirmed", message: "That upload was already recorded." });
  }
  await ctx.tx.execute(
    sql`UPDATE pending_uploads SET confirmed_at = ${ctx.now} WHERE id = ${row.id}`,
  );
  return { key: row.storage_key };
}

/**
 * Reads stored bytes back, hashes them, and records their File, reusing a File the caller can see
 * with the same hash. Refuses when nothing is stored under the key yet.
 */
export async function recordUpload(
  ctx: OperationContext,
  input: { fileId: string; key: string; originalName: string },
): Promise<string> {
  const stored = await ctx.ports.storage.head(input.key);
  const body = stored ? await ctx.ports.storage.read(input.key) : null;
  if (!stored || !body)
    throw refused({ code: "upload-missing", message: "The upload has not arrived yet." });
  const { sha256, size } = await sha256Of(body);
  return recordFile(ctx, {
    fileId: input.fileId,
    key: input.key,
    sha256,
    size,
    contentType: stored.contentType,
    originalName: input.originalName,
  });
}

/**
 * Removes expired uploads, confirmed or not, and deletes the stored bytes of the ones never
 * confirmed; a confirmed upload's bytes belong to its File. Runs in the worker's maintenance under
 * the worker session, whose policy shows expired rows by the database clock. A storage failure
 * rolls the transaction back, so the rows stay for the next pass. Answers how many rows went.
 */
export async function purgeAbandonedUploads(
  tx: Tx,
  storage: StoragePort,
  limit = UPLOAD_PURGE_LIMIT,
): Promise<number> {
  const deleted = await rows<{ storage_key: string; confirmed_at: Date | null }>(
    tx,
    sql`DELETE FROM pending_uploads
         WHERE id IN (SELECT id FROM pending_uploads WHERE expires_at < now() ORDER BY expires_at LIMIT ${limit})
           AND expires_at < now()
        RETURNING storage_key, confirmed_at`,
  );
  for (const row of deleted) {
    if (!row.confirmed_at) await storage.delete(row.storage_key);
  }
  return deleted.length;
}

/** Marks a Version that could not be processed as failed, once; answers whether it did. */
export async function failDocumentVersion(
  ctx: OperationContext,
  versionId: string,
  reason = PROCESSING_FAILED_REASON,
): Promise<boolean> {
  const failed = await rows<{ id: string; document_id: string }>(
    ctx.tx,
    sql`UPDATE document_versions SET status = 'failed', failure_reason = ${reason}
         WHERE id = ${versionId} AND status IN ('received', 'processed')
        RETURNING id, document_id`,
  );
  const version = failed[0];
  if (!version) return false;
  await emitEvents(ctx.tx, scopeOf(ctx), [
    {
      type: "document_version.failed",
      subjectId: version.id,
      payload: {
        document_version_id: version.id,
        document_id: version.document_id,
        reason,
      },
    },
  ]);
  return true;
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
    const id = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO document_types (id, organization_id, slug, name, created_by_actor_id) VALUES (${id}, ${ctx.session.organizationId}, ${input.slug}, ${input.name}, ${ctx.actor.id})`,
    );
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
    const file = await one<z.input<typeof FileInfo> & { storage_key: string }>(
      ctx.tx,
      sql`SELECT id, sha256, size_bytes::float8 AS size_bytes, content_type, original_name, storage_key FROM files WHERE id = ${version.file_id}`,
    );
    if (!file) throw notFound("That document version was not found.");
    const { storage_key, ...info } = file;
    const download_url = await ctx.ports.storage.signedDownloadUrl({
      key: storage_key,
      ttlSeconds: DOWNLOAD_TTL_SECONDS,
      filename: file.original_name,
    });
    return { version, file: info, download_url };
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
    if (document.archived_at)
      throw refused({
        code: "document-archived",
        message: "An archived document takes no new versions.",
      });
    const expiresAt = new Date(
      ctx.now.getTime() + (UPLOAD_TTL_SECONDS + UPLOAD_ROW_GRACE_SECONDS) * 1000,
    );
    const reserved = await reservePendingUpload(ctx, {
      documentId: document.id,
      projectId: document.project_id,
      contentType: input.content_type,
      sizeBytes: input.size_bytes,
      expiresAt,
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
    if (document.archived_at)
      throw refused({
        code: "document-archived",
        message: "An archived document takes no new versions.",
      });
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
    const source = ctx.ports.documentSources[input.provider];
    if (!source) throw notFound("There is no document source by that name.");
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
    if (document.archived_at)
      throw refused({
        code: "document-archived",
        message: "An archived document takes no new versions.",
      });
    const source = ctx.ports.documentSources[input.provider];
    if (!source) throw notFound("There is no document source by that name.");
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
    const fileId = uuidv7();
    const key = `${ctx.session.organizationId}/${fileId}`;
    const chunks: Uint8Array[] = [];
    for await (const chunk of fetched.body) chunks.push(chunk);
    const bytes = new Uint8Array(Buffer.concat(chunks));
    await ctx.ports.storage.put(key, bytes, fetched.contentType);
    ctx.onRollback(() => ctx.ports.storage.delete(key));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const recorded = await recordFile(ctx, {
      fileId,
      key,
      sha256,
      size: bytes.byteLength,
      contentType: fetched.contentType,
      originalName: fetched.name,
    });
    // Where a provider sends no notifications, the item is polled for changes while it is bound.
    await scheduleSourceCheck(ctx.tx, scopeOf(ctx));
    return insertVersion(ctx, document, {
      fileId: recorded,
      source: source.provider,
      sourceItemId: input.item_id,
      sourceVersion: fetched.version,
      sourceAccount: fetched.account,
      ...(input.note ? { note: input.note } : {}),
    });
  },
});

function translateSource(error: unknown): ServiceError {
  if (isPortError(error, "not_found"))
    return refused({ code: "source-missing", message: "That item is no longer in the source." });
  if (isPortError(error, "version_changed"))
    return refused({
      code: "source-changed",
      message: "The item changed since that version. Pick it again.",
    });
  if (isPortError(error, "invalid_item")) return invalid("That item id is not valid.");
  if (isPortError(error, "invalid_input")) return invalid("That page size or cursor is not valid.");
  if (isPortError(error))
    return new ServiceError("unavailable", "The document source is not available.");
  throw error;
}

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
      storage_key: string | null;
      original_name: string | null;
    }>(
      ctx.tx,
      sql`SELECT r.id, r.kind, r.created_at, r.content, f.storage_key, f.original_name
            FROM renditions r LEFT JOIN files f ON f.id = r.file_id
           WHERE r.document_version_id = ${version.id} AND r.kind = ${input.kind}`,
    );
    if (!rendition) throw notFound("That version has no rendition of that kind.");
    const download_url = rendition.storage_key
      ? await ctx.ports.storage.signedDownloadUrl({
          key: rendition.storage_key,
          ttlSeconds: DOWNLOAD_TTL_SECONDS,
          ...(rendition.original_name ? { filename: rendition.original_name } : {}),
        })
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

/**
 * The processing job (docs/documents.md, Processing): extracts the Version's text into a `text`
 * Rendition when the format has text, marks it ready, and moves the Document's current Version to
 * it only when it is newer than the current one, so a slow job for an older Version never moves the
 * pointer back. When the pointer moves, every Evidence item on an open Case still bound to an
 * earlier Version is stale, and each gets a `document_version.stale` event. A format without text
 * leaves the Version ready with no Rendition. A retryable failure throws, and the job runs again.
 * `extracted` is the text already taken from the Version's bytes outside the transaction, as the
 * emailed upload does before it takes the Case lock; the bytes are then not read again here.
 */
export async function processDocumentVersion(
  ctx: OperationContext,
  versionId: string,
  extracted?: ExtractedText,
): Promise<"ready" | "skipped"> {
  // Read without a lock: extraction can be slow, and a command binding this Version holds its Case
  // lock while it reads the Version, so it must find it `processed` at once and refuse, not wait.
  const version = await one<{
    id: string;
    status: string;
    document_id: string;
    project_id: string | null;
    version_number: number;
    storage_key: string;
    content_type: string;
  }>(
    ctx.tx,
    sql`SELECT v.id, v.status, v.document_id, v.project_id, v.version_number, f.storage_key, f.content_type
          FROM document_versions v JOIN files f ON f.id = v.file_id
         WHERE v.id = ${versionId}`,
  );
  if (version?.status !== "processed") return "skipped";
  const text = extracted ?? (await extractVersionText(ctx, version));
  // Then the Version, then its Document, the order every writer of both takes. Another run may
  // have finished or failed the Version meanwhile.
  const locked = await one<{ status: string }>(
    ctx.tx,
    sql`SELECT status FROM document_versions WHERE id = ${version.id} FOR UPDATE`,
  );
  if (locked?.status !== "processed") return "skipped";
  if ("text" in text) {
    await ctx.tx.execute(
      sql`INSERT INTO renditions (id, organization_id, project_id, document_version_id, kind, content, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${version.project_id}, ${version.id}, 'text', ${text.text}, ${ctx.actor.id})
          ON CONFLICT (document_version_id, kind) DO NOTHING`,
    );
  }
  const current = await one<{ current_version_id: string | null }>(
    ctx.tx,
    sql`SELECT current_version_id FROM documents WHERE id = ${version.document_id} FOR UPDATE`,
  );
  // `ready_at` is read once the Document is locked, since a package holds a share lock on the
  // Documents its Evidence names: a Version made ready after a package was read is never ready by
  // that package's `as_of`.
  const readyAt = ctx.clock.now();
  await ctx.tx.execute(
    sql`UPDATE document_versions SET status = 'ready', ready_at = ${readyAt} WHERE id = ${version.id}`,
  );
  const currentNumber = current?.current_version_id
    ? (
        await one<{ version_number: number }>(
          ctx.tx,
          sql`SELECT version_number FROM document_versions WHERE id = ${current.current_version_id}`,
        )
      )?.version_number
    : undefined;
  const advanced = currentNumber === undefined || version.version_number > currentNumber;
  if (advanced) {
    await ctx.tx.execute(
      sql`UPDATE documents SET current_version_id = ${version.id} WHERE id = ${version.document_id}`,
    );
  }
  const stale = advanced
    ? await rows<{ id: string; case_id: string; document_version_id: string }>(
        ctx.tx,
        sql`SELECT e.id, e.case_id, e.document_version_id
              FROM evidence e
              JOIN document_versions bound ON bound.id = e.document_version_id
              JOIN cases c ON c.id = e.case_id
             WHERE bound.document_id = ${version.document_id}
               AND bound.version_number < ${version.version_number}
               AND c.final_state IS NULL
               AND NOT EXISTS (SELECT 1 FROM evidence n WHERE n.supersedes_evidence_id = e.id)
             ORDER BY e.id`,
      )
    : [];
  await emitEvents(ctx.tx, { ...scopeOf(ctx), now: readyAt }, [
    {
      type: "document_version.ready",
      subjectId: version.id,
      payload: { document_version_id: version.id, document_id: version.document_id },
    },
    ...stale.map((e) => staleEvent(e, version.document_id, version.id, "newer_version")),
  ]);
  return "ready";
}

/** Reads a Version's stored bytes and extracts their text. */
async function extractVersionText(
  ctx: OperationContext,
  version: { storage_key: string; content_type: string },
): Promise<ExtractedText> {
  const body = await ctx.ports.storage.read(version.storage_key);
  if (!body) throw new Error("The version's bytes are not in storage.");
  return ctx.ports.documentProcessing.extractText({ body, contentType: version.content_type });
}
