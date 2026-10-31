import { uuidv7 } from "@ofrecord/db/ids";
import type { ExtractedText } from "@ofrecord/ports";
import type { DocumentRow, DocumentTypeRow, DocumentVersionRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/documents";
import { fileName, MAX_UPLOAD_BYTES } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { invalid, notFound, refused, slugTaken } from "../errors.ts";
import { idPage } from "../pagination.ts";
import { refuseArchived } from "../projects.ts";
import { runAs } from "../registry/context.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one, rows, type Tx } from "../session/index.ts";
import { orgOrProject, uuidArray } from "../sql.ts";
import { nextVersionNumber } from "../versions.ts";
import {
  type PendingRead,
  pendingReadColumns,
  pendingUpload,
  putAndReadBack,
  readOf,
  readStoredFile,
  recordFile,
  requireNotArchived,
  reservePendingUpload,
  reserveUpload,
  signedFile,
  UNKNOWN_CONTENT_TYPE,
  uploadMissing,
} from "./files.ts";
import { documentProcessing, processDocumentVersion } from "./processing.ts";
import { scheduleSourceCheck } from "./source-check.ts";
import { sourceNamed, translateSource } from "./sources.ts";

/**
 * The document operations (docs/documents.md): document types, Documents, and their Versions. A
 * Version arrives by upload (a signed URL, then confirm) or from a source provider (one exact
 * external version), is `processed` once its bytes and hash are recorded, and moves on to
 * processing.
 */
const typeColumns = sql`id, slug, name, outside, archived_at, created_at`;
const documentColumns = sql`id, project_id, document_type_slug, name, current_version_id, archived_at, created_at, updated_at, created_by_actor_id`;
const versionColumns = sql`id, document_id, version_number, file_id, status, failure_reason, source, source_item_id, source_version, source_account, source_changed_at, ready_at, channel, note, created_at, created_by_actor_id`;

export async function loadDocument(tx: Tx, id: string, lock = false) {
  const d = await one<z.input<typeof DocumentRow>>(
    tx,
    sql`SELECT ${documentColumns} FROM documents WHERE id = ${id}${lock ? sql` FOR UPDATE` : sql``}`,
  );
  if (!d) throw notFound("That document was not found.");
  return d;
}

async function loadVersion(tx: Tx, id: string) {
  const v = await one<z.input<typeof DocumentVersionRow>>(
    tx,
    sql`SELECT ${versionColumns} FROM document_versions WHERE id = ${id}`,
  );
  if (!v) throw notFound("That document version was not found.");
  return v;
}

/** A document the caller may change: loaded, then held to its Project's write permission and open Project. */
async function writableDocument(ctx: OperationContext, id: string) {
  const document = await loadDocument(ctx.tx, id);
  ctx.permissions.requireOn(document.project_id, "write");
  await refuseArchived(ctx.tx, document.project_id);
  return document;
}

/**
 * A document that takes a new Version: writable and not archived. Given `lock`, it is read again
 * `FOR UPDATE` and checked under that lock, so an `archive-document` that commits first is seen and
 * one that comes later waits for the Version.
 */
async function documentForVersion(ctx: OperationContext, id: string, lock = false) {
  const writable = await writableDocument(ctx, id);
  const document = lock ? await loadDocument(ctx.tx, id, true) : writable;
  requireNotArchived(document);
  return document;
}

/** A version the caller may read: loaded, then held to its document's Project's read permission. */
async function readableVersion(ctx: OperationContext, id: string) {
  const version = await loadVersion(ctx.tx, id);
  const document = await loadDocument(ctx.tx, version.document_id);
  ctx.permissions.requireOn(document.project_id, "read");
  return version;
}

/**
 * Inserts a `processed` Version and, given the text already extracted from its bytes outside the
 * transaction, makes it ready now; otherwise enqueues its processing. Phase 1 document types accept
 * every content type.
 */
export async function insertVersion(
  ctx: OperationContext,
  document: z.input<typeof DocumentRow>,
  input: {
    fileId: string;
    /** The file's name as this Version was added under (quality I-5), kept on the Version. */
    originalName: string;
    source: string;
    sourceItemId?: string;
    sourceVersion?: string;
    sourceAccount?: string;
    note?: string;
    extracted?: ExtractedText | undefined;
  },
) {
  // The pointer moves when processing finishes, not here (docs/documents.md, processing states).
  const { next: versionNumber } = await nextVersionNumber(
    ctx.tx,
    { table: sql`documents`, id: document.id },
    { table: sql`document_versions`, parentColumn: sql`document_id` },
  );
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO document_versions (id, organization_id, project_id, document_id, version_number, file_id, status, source, source_item_id, source_version, source_account, channel, note, original_name, created_at, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${document.project_id}, ${document.id}, ${versionNumber}, ${input.fileId}, 'processed', ${input.source},
                ${input.sourceItemId ?? null}, ${input.sourceVersion ?? null}, ${input.sourceAccount ?? null}, ${ctx.channel}, ${input.note ?? null}, ${fileName(input.originalName)}, ${ctx.now}, ${ctx.actor.id})`,
  );
  if (input.extracted) await processDocumentVersion(ctx, id, input.extracted);
  else await documentProcessing.enqueue(ctx.tx, scopeOf(ctx), { document_version_id: id });
  return loadVersion(ctx.tx, id);
}

/**
 * Creates a document type unless the Organization has one with its slug; answers the new row.
 * An outside participant may send files of it unasked only where `outside` is true (wave 7, ET-10;
 * final review): what is offered to someone outside is chosen, never assumed.
 */
export function ensureDocumentType(
  ctx: OperationContext,
  input: { slug: string; name: string; outside?: boolean | undefined },
) {
  return one<z.input<typeof DocumentTypeRow>>(
    ctx.tx,
    sql`INSERT INTO document_types (id, organization_id, slug, name, outside, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${input.slug}, ${input.name}, ${input.outside ?? false}, ${ctx.actor.id})
        ON CONFLICT (organization_id, slug) DO NOTHING RETURNING ${typeColumns}`,
  );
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
  if (!type) throw invalid("There is no document type by that slug.");
  const document = await exactlyOne<z.input<typeof DocumentRow>>(
    ctx.tx,
    sql`INSERT INTO documents (id, organization_id, project_id, document_type_slug, name, created_at, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${input.projectId}, ${input.documentTypeSlug}, ${input.name}, ${ctx.now}, ${ctx.actor.id})
        RETURNING ${documentColumns}`,
    "document",
  );
  documentEvent(ctx, "document.created", document);
  return document;
}

/**
 * A Document's own change (ADR 0011), read only where the Document is: its subject the Document,
 * its Project the Document's, and its id in the payload.
 */
function documentEvent(
  ctx: OperationContext,
  type: "document.created" | "document.updated" | "document.archived",
  document: { id: string; project_id: string | null },
): void {
  ctx.emit([
    {
      type,
      subjectId: document.id,
      projectId: document.project_id,
      payload: { document_id: document.id },
    },
  ]);
}

/** Documents by id, those the caller cannot read left out (ADR 0011, the delta). */
export function documentsByIds(ctx: OperationContext, ids: readonly string[]) {
  return rows<z.input<typeof DocumentRow>>(
    ctx.tx,
    sql`SELECT ${documentColumns} FROM documents
         WHERE id = ANY(${uuidArray([...ids])}) AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})
         ORDER BY id`,
  );
}

const listDocumentTypes = implement(contracts.listDocumentTypes, {
  scope: "organization",
  async handler(ctx, input) {
    const from = sql`${typeColumns} FROM document_types`;
    return idPage<z.input<typeof DocumentTypeRow>>(
      ctx.tx,
      input,
      contracts.listDocumentTypes.name,
      from,
    );
  },
});

const createDocumentType = implement(contracts.createDocumentType, {
  scope: "organization",
  async handler(ctx, input) {
    const created = await ensureDocumentType(ctx, input);
    if (!created) throw slugTaken("document type", input.slug, null);
    return created;
  },
});

/** Whether outside participants may send a type (wave 7, review B2); refuses a type the Organization lacks. */
const updateDocumentType = implement(contracts.updateDocumentType, {
  scope: "organization",
  async handler(ctx, input) {
    const updated = await one<z.input<typeof DocumentTypeRow>>(
      ctx.tx,
      sql`UPDATE document_types SET outside = ${input.outside} WHERE slug = ${input.slug}
           RETURNING ${typeColumns}`,
    );
    if (!updated) throw notFound("That document type was not found.");
    return updated;
  },
});

const listDocuments = implement(contracts.listDocuments, {
  scope: "handler",
  async handler(ctx, input) {
    return idPage<z.input<typeof DocumentRow>>(
      ctx.tx,
      input,
      contracts.listDocuments.name,
      sql`${documentColumns} FROM documents`,
      sql`${orgOrProject(input.project_id, ctx)}
             AND (${input.document_type_slug ?? null}::text IS NULL OR document_type_slug = ${input.document_type_slug ?? null}::text)
             AND (${input.include_archived ?? false}::boolean OR archived_at IS NULL)`,
    );
  },
});

const getDocument = implement(contracts.getDocument, {
  scope: "handler",
  async handler(ctx, input) {
    const document = await loadDocument(ctx.tx, input.document_id);
    ctx.permissions.requireOn(document.project_id, "read");
    const current_version = document.current_version_id
      ? await loadVersion(ctx.tx, document.current_version_id)
      : null;
    return { document, current_version };
  },
});

const createDocument = implement(contracts.createDocument, {
  scope: "handler",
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

const updateDocument = implement(contracts.updateDocument, {
  scope: "handler",
  async handler(ctx, input) {
    const document = await writableDocument(ctx, input.document_id);
    documentEvent(ctx, "document.updated", document);
    return exactlyOne<z.input<typeof DocumentRow>>(
      ctx.tx,
      sql`UPDATE documents SET name = ${input.name} WHERE id = ${document.id} RETURNING ${documentColumns}`,
      "document",
    );
  },
});

const archiveDocument = implement(contracts.archiveDocument, {
  scope: "handler",
  async handler(ctx, input) {
    const document = await writableDocument(ctx, input.document_id);
    const archived = await ctx.tx.execute(
      sql`UPDATE documents SET archived_at = ${ctx.now} WHERE id = ${document.id} AND archived_at IS NULL`,
    );
    if (archived.rowCount) documentEvent(ctx, "document.archived", document);
    return loadDocument(ctx.tx, document.id);
  },
});

const listDocumentVersions = implement(contracts.listDocumentVersions, {
  scope: "handler",
  async handler(ctx, input) {
    const document = await loadDocument(ctx.tx, input.document_id);
    ctx.permissions.requireOn(document.project_id, "read");
    return idPage<z.input<typeof DocumentVersionRow>>(
      ctx.tx,
      input,
      contracts.listDocumentVersions.name,
      sql`${versionColumns} FROM document_versions`,
      sql`document_id = ${document.id}`,
    );
  },
});

const getDocumentVersion = implement(contracts.getDocumentVersion, {
  scope: "handler",
  async handler(ctx, input) {
    const version = await readableVersion(ctx, input.document_version_id);
    const named = await one<{ original_name: string }>(
      ctx.tx,
      sql`SELECT original_name FROM document_versions WHERE id = ${version.id}`,
    );
    const signed = await signedFile(ctx, version.file_id, named?.original_name);
    if (!signed) throw notFound("That document version was not found.");
    return {
      version,
      file: signed.file,
      download_url: signed.url,
      download_url_expires_at: signed.expiresAt.toISOString(),
    };
  },
});

const createDocumentVersion = implement(contracts.createDocumentVersion, {
  scope: "handler",
  async handler(ctx, input) {
    const document = await documentForVersion(ctx, input.document_id);
    return reserveUpload(ctx, {
      documentId: document.id,
      projectId: document.project_id,
      contentType: input.content_type,
      sizeBytes: input.size_bytes,
    });
  },
});

/**
 * An upload for a file to add to a case, before any document exists (docs/documents.md); a browser
 * that names no type sends it as the type the emailed page uses.
 */
const createUpload = implement(contracts.createUpload, {
  scope: "project",
  async handler(ctx, input) {
    return reserveUpload(ctx, {
      documentId: null,
      projectId: input.project_id,
      contentType: input.content_type.trim() || UNKNOWN_CONTENT_TYPE,
      sizeBytes: input.size_bytes,
      purpose: input.purpose,
      originalName: input.original_name,
    });
  },
});

/**
 * Reads the caller's own upload once its bytes have arrived (wave 7): hashed and its text extracted
 * in `prepare`, outside any transaction, and kept with the upload, so the Checks a new case's form
 * runs read the file and `start-case` binds it without reading it again. Read before, it answers
 * what was read; never read twice.
 */
const readUploadOperation = implement(contracts.readUpload, {
  scope: "project",
  async prepare(deps, caller, input) {
    const row = await runAs(deps, caller, contracts.readUpload.name, (ctx) =>
      ownUpload(ctx, input),
    );
    return readOf(row) ?? readStoredFile(deps.ports, row.storage_key, row.content_type);
  },
  async handler(ctx, input, read) {
    await ownUpload(ctx, input);
    const text = read.extracted && "text" in read.extracted ? read.extracted.text : null;
    await ctx.tx.execute(
      sql`UPDATE pending_uploads SET sha256 = ${read.sha256}, read_size = ${read.size}, read_text = ${text}, read_at = ${ctx.now}
           WHERE id = ${input.file_id} AND read_at IS NULL`,
    );
    return { file_id: input.file_id, size_bytes: read.size, has_text: text !== null };
  },
});

/** The caller's own upload for a case in the Project, not yet added; refused otherwise. */
async function ownUpload(ctx: OperationContext, input: { project_id: string; file_id: string }) {
  const row = await one<PendingRead & { confirmed_at: Date | null }>(
    ctx.tx,
    sql`SELECT ${pendingReadColumns}, confirmed_at FROM pending_uploads
         WHERE id = ${input.file_id} AND project_id = ${input.project_id} AND document_id IS NULL
           AND expires_at > ${ctx.now}`,
  );
  if (!row) throw uploadMissing();
  if (row.confirmed_at)
    throw refused({ code: "upload-confirmed", message: "That upload was already added." });
  return row;
}

/**
 * The upload's bytes are read back, hashed, and their text extracted in `prepare`, outside the
 * transaction, as a file added to a case is; the transaction locks the Document, checks it again,
 * and records the Version, ready with that text.
 */
const confirmDocumentVersion = implement(contracts.confirmDocumentVersion, {
  scope: "handler",
  async prepare(deps, caller, input) {
    const upload = await runAs(deps, caller, contracts.confirmDocumentVersion.name, async (ctx) => {
      await documentForVersion(ctx, input.document_id);
      return pendingUpload(
        ctx,
        { fileId: input.file_id, documentId: input.document_id },
        { confirm: false },
      );
    });
    return readStoredFile(deps.ports, upload.key, upload.contentType, true);
  },
  async handler(ctx, input, read) {
    const document = await documentForVersion(ctx, input.document_id, true);
    const upload = { fileId: input.file_id, documentId: document.id };
    const { key } = await pendingUpload(ctx, upload, { confirm: true });
    const fileId = await recordFile(ctx, {
      fileId: input.file_id,
      key,
      contentType: read.contentType,
      originalName: input.original_name,
      sha256: read.sha256,
      size: read.size,
    });
    return insertVersion(ctx, document, {
      fileId,
      originalName: input.original_name,
      source: "upload",
      ...(input.note ? { note: input.note } : {}),
      extracted: read.extracted,
    });
  },
});

const listSourceItems = implement(contracts.listSourceItems, {
  scope: "organization",
  async handler(ctx, input) {
    const source = sourceNamed(ctx, input.provider);
    try {
      const listing = await source.list({
        account: ctx.actor.id,
        ...(input.parent_id ? { parentId: input.parent_id } : {}),
        ...(input.cursor ? { cursor: input.cursor } : {}),
        limit: input.limit,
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

/**
 * The item is fetched, stored, and read back in `prepare`, so no network call or read holds the
 * transaction; the transaction locks the Document, checks it again, and records the File and the
 * Version. The Document is checked before the item is fetched; once its type is known, and before
 * its bytes are stored, the item is reserved as an upload in a short transaction that checks the
 * Document again, as a mail's attachments are (docs/documents.md, Processing): the
 * Version's transaction confirms it, and bytes no commit keeps are removed with the abandoned
 * uploads whatever ends the request, a refusal, a crash, or a rehearsal's rollback. The local
 * source reads a file whole rather than streaming it, and refuses one over the upload maximum, so
 * a fetch holds at most that much.
 */
const importSourceItem = implement(contracts.importSourceItem, {
  scope: "handler",
  async prepare(deps, caller, input) {
    const source = sourceNamed(deps, input.provider);
    const name = contracts.importSourceItem.name;
    // The Document is checked as the caller before the app is asked, so a caller who could not
    // add a Version causes no fetch (the operation checks its own scope, so the registry does not).
    await runAs(deps, caller, name, (ctx) => documentForVersion(ctx, input.document_id));
    const fetched = await source
      .fetch({ account: caller.actor.id, itemId: input.item_id, version: input.version })
      .catch((error: unknown) => {
        throw translateSource(error);
      });
    const reserved = await runAs(deps, caller, name, async (ctx) => {
      const document = await documentForVersion(ctx, input.document_id);
      return reservePendingUpload(ctx, {
        documentId: document.id,
        projectId: document.project_id,
        contentType: fetched.contentType,
        // The most the bytes may hold: the size is known only once they are stored.
        sizeBytes: MAX_UPLOAD_BYTES,
        originalName: fetched.name,
      });
    }).catch(async (error: unknown) => {
      await fetched.body.cancel().catch(() => {});
      throw error;
    });
    const read = await putAndReadBack(
      deps.ports,
      reserved.key,
      fetched.body,
      fetched.contentType,
      true,
    );
    return {
      ...read,
      fileId: reserved.id,
      key: reserved.key,
      name: fetched.name,
      version: fetched.version,
    };
  },
  async handler(ctx, input, item) {
    const document = await documentForVersion(ctx, input.document_id, true);
    await pendingUpload(ctx, { fileId: item.fileId, documentId: document.id }, { confirm: true });
    const fileId = await recordFile(ctx, { ...item, originalName: item.name });
    // Where a provider sends no notifications, the item is polled for changes while it is bound.
    await scheduleSourceCheck(ctx.tx, scopeOf(ctx));
    return insertVersion(ctx, document, {
      fileId,
      originalName: item.name,
      source: sourceNamed(ctx, input.provider).provider,
      sourceItemId: input.item_id,
      sourceVersion: item.version,
      sourceAccount: ctx.actor.id,
      ...(input.note ? { note: input.note } : {}),
      extracted: item.extracted,
    });
  },
});

const getRendition = implement(contracts.getRendition, {
  scope: "handler",
  async handler(ctx, input) {
    const version = await readableVersion(ctx, input.document_version_id);
    const rendition = await one<
      z.input<typeof contracts.RenditionInfo> & { content: string | null; file_id: string | null }
    >(
      ctx.tx,
      sql`SELECT id, kind, created_at, content, file_id FROM renditions
           WHERE document_version_id = ${version.id} AND kind = ${input.kind}`,
    );
    if (!rendition) throw notFound("That version has no rendition of that kind.");
    const signed = rendition.file_id ? await signedFile(ctx, rendition.file_id) : null;
    return {
      rendition: { id: rendition.id, kind: rendition.kind, created_at: rendition.created_at },
      content: rendition.content,
      download_url: signed?.url ?? null,
      download_url_expires_at: signed?.expiresAt.toISOString() ?? null,
    };
  },
});

export const documentOperations = [
  listDocumentTypes,
  createDocumentType,
  updateDocumentType,
  listDocuments,
  getDocument,
  createDocument,
  updateDocument,
  archiveDocument,
  listDocumentVersions,
  getDocumentVersion,
  createDocumentVersion,
  createUpload,
  readUploadOperation,
  confirmDocumentVersion,
  getRendition,
  listSourceItems,
  importSourceItem,
];
