import { createHash } from "node:crypto";
import { uuidv7 } from "@ofrecord/db/ids";
import { isPortError } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { invalid, notFound, refused, ServiceError } from "../errors.ts";
import { emitEvents } from "../events.ts";
import { enqueue } from "../jobs/queue.ts";
import { decodeCursor, page, pageInput, toPage } from "../pagination.ts";
import { defineOperation, type OperationContext } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";

/**
 * Documents, Versions, Files, document types, and sources (docs/documents.md). A Version arrives
 * by upload (a signed URL, then confirm) or from a source provider (one exact external version),
 * is `received` once its bytes and hash are recorded, `processed` once its content type is
 * accepted and processing is requested, and `ready` when the processing job finishes.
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
  channel: z.string(),
  note: z.string().nullable(),
  created_at: z.string(),
  created_by_actor_id: z.string(),
});

const typeColumns = sql`id, slug, name, archived_at, created_at, updated_at`;
const documentColumns = sql`id, project_id, document_type_slug, name, current_version_id, archived_at, created_at, updated_at, created_by_actor_id`;
const versionColumns = sql`id, document_id, version_number, file_id, status, failure_reason, source, source_item_id, source_version, source_account, channel, note, created_at, created_by_actor_id`;
const slug = z.string().regex(/^[a-z][a-z0-9_-]*$/);
export const UPLOAD_TTL_SECONDS = 15 * 60;
export const DOWNLOAD_TTL_SECONDS = 5 * 60;
export const MAX_UPLOAD_BYTES = 256 * 1024 * 1024;
export const PROCESS_VERSION_JOB = "process-document-version";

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

const requireWrite = (ctx: OperationContext, projectId: string | null) =>
  ctx.require(projectId === null ? "org.definitions.manage" : "project.write", projectId);
const requireRead = (ctx: OperationContext, projectId: string | null) => {
  if (projectId !== null) ctx.require("project.read", projectId);
};

async function sha256Of(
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
async function recordFile(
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
async function insertVersion(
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
  await ctx.tx.execute(sql`SELECT id FROM documents WHERE id = ${document.id} FOR UPDATE`);
  const last = await one<{ n: number }>(
    ctx.tx,
    sql`SELECT COALESCE(MAX(version_number), 0)::int AS n FROM document_versions WHERE document_id = ${document.id}`,
  );
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO document_versions (id, organization_id, project_id, document_id, version_number, file_id, status, source, source_item_id, source_version, source_account, channel, note, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${document.project_id}, ${document.id}, ${(last?.n ?? 0) + 1}, ${input.fileId}, 'received', ${input.source},
                ${input.sourceItemId ?? null}, ${input.sourceVersion ?? null}, ${input.sourceAccount ?? null}, ${ctx.channel}, ${input.note ?? null}, ${ctx.actor.id})`,
  );
  // Phase 1 document types accept every content type; processing is the worker's.
  await ctx.tx.execute(sql`UPDATE document_versions SET status = 'processed' WHERE id = ${id}`);
  await enqueue(
    ctx.tx,
    { organizationId: ctx.session.organizationId, by: ctx.actor.id, now: ctx.now },
    {
      kind: PROCESS_VERSION_JOB,
      payload: { document_version_id: id, document_id: document.id },
      key: `${PROCESS_VERSION_JOB}:${id}`,
    },
  );
  return loadVersion(ctx.tx, id);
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
    const after = decodeCursor(input.cursor);
    const items = await rows<z.input<typeof DocumentTypeRow>>(
      ctx.tx,
      sql`SELECT ${typeColumns} FROM document_types WHERE (${after}::uuid IS NULL OR id > ${after}::uuid) ORDER BY id LIMIT ${input.limit + 1}`,
    );
    return toPage(items, input.limit);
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
    return one<z.input<typeof DocumentTypeRow>>(
      ctx.tx,
      sql`SELECT ${typeColumns} FROM document_types WHERE id = ${id}`,
    ) as Promise<z.input<typeof DocumentTypeRow>>;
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
    project_id: z.string().nullable().optional(),
    document_type_slug: z.string().optional(),
    include_archived: z.coerce.boolean().optional(),
    ...pageInput,
  }),
  output: page(DocumentRow),
  permissions: ["project.read"],
  phase: 1,
  description: "The documents the caller can see.",
  async handler(ctx, input) {
    const after = decodeCursor(input.cursor);
    const items = await rows<z.input<typeof DocumentRow>>(
      ctx.tx,
      sql`SELECT ${documentColumns} FROM documents
           WHERE (${input.project_id ?? null}::uuid IS NULL OR project_id IS NULL OR project_id = ${input.project_id ?? null}::uuid)
             AND (${input.document_type_slug ?? null}::text IS NULL OR document_type_slug = ${input.document_type_slug ?? null}::text)
             AND (${input.include_archived ?? false}::boolean OR archived_at IS NULL)
             AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})
             AND (${after}::uuid IS NULL OR id > ${after}::uuid) ORDER BY id LIMIT ${input.limit + 1}`,
    );
    return toPage(items, input.limit);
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
    requireRead(ctx, document.project_id);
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
    project_id: z.string().nullable().optional(),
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
    requireWrite(ctx, projectId);
    const type = await one<{ id: string }>(
      ctx.tx,
      sql`SELECT id FROM document_types WHERE slug = ${input.document_type_slug} AND archived_at IS NULL`,
    );
    if (!type) throw invalid("There is no document type by that name.");
    const id = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO documents (id, organization_id, project_id, document_type_slug, name, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${projectId}, ${input.document_type_slug}, ${input.name}, ${ctx.actor.id})`,
    );
    return loadDocument(ctx.tx, id);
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
    requireWrite(ctx, document.project_id);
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
    requireWrite(ctx, document.project_id);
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
    requireRead(ctx, document.project_id);
    const after = decodeCursor(input.cursor);
    const items = await rows<z.input<typeof DocumentVersionRow>>(
      ctx.tx,
      sql`SELECT ${versionColumns} FROM document_versions WHERE document_id = ${document.id} AND (${after}::uuid IS NULL OR id > ${after}::uuid) ORDER BY id LIMIT ${input.limit + 1}`,
    );
    return toPage(items, input.limit);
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
    requireRead(ctx, document.project_id);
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
    "Starts a new version by upload: answers a signed upload link; confirm the upload to create the version.",
  async handler(ctx, input) {
    const document = await loadDocument(ctx.tx, input.document_id);
    requireWrite(ctx, document.project_id);
    if (document.archived_at)
      throw refused({
        code: "document-archived",
        message: "An archived document takes no new versions.",
      });
    const fileId = uuidv7();
    const upload = await ctx.ports.storage.signedUploadUrl({
      key: `${ctx.session.organizationId}/${fileId}`,
      contentType: input.content_type,
      maxSizeBytes: input.size_bytes,
      ttlSeconds: UPLOAD_TTL_SECONDS,
    });
    return {
      file_id: fileId,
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
  errors: ["upload-missing", "document-archived"],
  phase: 1,
  description:
    "Confirms an upload: reads the stored bytes back, records their hash and size, and creates the version.",
  async handler(ctx, input) {
    const document = await loadDocument(ctx.tx, input.document_id);
    requireWrite(ctx, document.project_id);
    if (document.archived_at)
      throw refused({
        code: "document-archived",
        message: "An archived document takes no new versions.",
      });
    const key = `${ctx.session.organizationId}/${input.file_id}`;
    const stored = await ctx.ports.storage.head(key);
    const body = stored ? await ctx.ports.storage.read(key) : null;
    if (!stored || !body)
      throw refused({ code: "upload-missing", message: "The upload has not arrived yet." });
    const { sha256, size } = await sha256Of(body);
    const fileId = await recordFile(ctx, {
      fileId: input.file_id,
      key,
      sha256,
      size,
      contentType: stored.contentType,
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
    requireWrite(ctx, document.project_id);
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
  if (isPortError(error))
    return new ServiceError("unavailable", "The document source is not available.");
  throw error;
}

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
  listSourceItems,
  importSourceItem,
];

/** The processing job: package 8 extracts text here; until then a Version is ready as soon as it is processed. */
export async function processDocumentVersion(
  ctx: OperationContext,
  versionId: string,
): Promise<"ready" | "skipped"> {
  const version = await one<{
    id: string;
    status: string;
    document_id: string;
    project_id: string | null;
  }>(
    ctx.tx,
    sql`SELECT id, status, document_id, project_id FROM document_versions WHERE id = ${versionId}`,
  );
  if (version?.status !== "processed") return "skipped";
  await ctx.tx.execute(sql`UPDATE document_versions SET status = 'ready' WHERE id = ${version.id}`);
  await ctx.tx.execute(
    sql`UPDATE documents SET current_version_id = ${version.id} WHERE id = ${version.document_id}`,
  );
  await emitEvents(
    ctx.tx,
    { organizationId: ctx.session.organizationId, actorId: ctx.actor.id, now: ctx.now },
    [
      {
        type: "document_version.ready",
        subjectId: version.id,
        payload: { document_version_id: version.id, document_id: version.document_id },
      },
    ],
  );
  return "ready";
}
