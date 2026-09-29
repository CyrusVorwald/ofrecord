import { uuidv7 } from "@ofrecord/db/ids";
import type { ExtractedText } from "@ofrecord/ports";
import type {
  DocumentRow,
  DocumentTypeRow,
  DocumentVersionRow,
  renditionKinds,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/documents";
import { MAX_PDF_READ_BYTES } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { invalid, notFound } from "../errors.ts";
import { pagedRows } from "../pagination.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one, type Tx } from "../session/index.ts";
import { nextVersionNumber } from "../versions.ts";
import {
  checkFileSize,
  confirmPendingUpload,
  recordUpload,
  requireNotArchived,
  reserveUpload,
  signedFile,
  storeFile,
  UNKNOWN_CONTENT_TYPE,
} from "./files.ts";
import { processDocumentVersion, processVersion } from "./processing.ts";
import { scheduleSourceCheck } from "./source-check.ts";
import { sourceNamed, translateSource } from "./sources.ts";

/**
 * The document operations (docs/documents.md): document types, Documents, and their Versions. A
 * Version arrives by upload (a signed URL, then confirm) or from a source provider (one exact
 * external version), is `received` once its bytes and hash are recorded, and moves on to
 * processing.
 */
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

/**
 * Inserts a `received` Version, moves it to `processed`, and enqueues its processing, or, given the
 * text already extracted from its bytes outside the transaction, makes it ready now.
 */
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
    extracted?: ExtractedText;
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
  if (input.extracted) await processDocumentVersion(ctx, id, input.extracted);
  else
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

export const listDocumentTypes = implement(contracts.listDocumentTypes, {
  scope: "organization",
  async handler(ctx, input) {
    return pagedRows<z.input<typeof DocumentTypeRow>>(
      ctx.tx,
      input,
      contracts.listDocumentTypes.name,
      sql`id`,
      (p) => sql`SELECT ${typeColumns} FROM document_types WHERE ${p.after} ${p.tail}`,
    );
  },
});

export const createDocumentType = implement(contracts.createDocumentType, {
  scope: "organization",
  async handler(ctx, input) {
    const id = await insertDocumentType(ctx, input);
    return exactlyOne<z.input<typeof DocumentTypeRow>>(
      ctx.tx,
      sql`SELECT ${typeColumns} FROM document_types WHERE id = ${id}`,
      "document type",
    );
  },
});

export const listDocuments = implement(contracts.listDocuments, {
  scope: "handler",
  async handler(ctx, input) {
    return pagedRows<z.input<typeof DocumentRow>>(
      ctx.tx,
      input,
      contracts.listDocuments.name,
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

export const getDocument = implement(contracts.getDocument, {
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

export const createDocument = implement(contracts.createDocument, {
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

export const updateDocument = implement(contracts.updateDocument, {
  scope: "handler",
  async handler(ctx, input) {
    const document = await loadDocument(ctx.tx, input.document_id);
    ctx.permissions.requireOn(document.project_id, "write");
    await ctx.tx.execute(sql`UPDATE documents SET name = ${input.name} WHERE id = ${document.id}`);
    return loadDocument(ctx.tx, document.id);
  },
});

export const archiveDocument = implement(contracts.archiveDocument, {
  scope: "handler",
  async handler(ctx, input) {
    const document = await loadDocument(ctx.tx, input.document_id);
    ctx.permissions.requireOn(document.project_id, "write");
    await ctx.tx.execute(
      sql`UPDATE documents SET archived_at = ${ctx.now} WHERE id = ${document.id} AND archived_at IS NULL`,
    );
    return loadDocument(ctx.tx, document.id);
  },
});

export const listDocumentVersions = implement(contracts.listDocumentVersions, {
  scope: "handler",
  async handler(ctx, input) {
    const document = await loadDocument(ctx.tx, input.document_id);
    ctx.permissions.requireOn(document.project_id, "read");
    return pagedRows<z.input<typeof DocumentVersionRow>>(
      ctx.tx,
      input,
      contracts.listDocumentVersions.name,
      sql`id`,
      (p) =>
        sql`SELECT ${versionColumns} FROM document_versions WHERE document_id = ${document.id} AND ${p.after} ${p.tail}`,
    );
  },
});

export const getDocumentVersion = implement(contracts.getDocumentVersion, {
  scope: "handler",
  async handler(ctx, input) {
    const version = await loadVersion(ctx.tx, input.document_version_id);
    const document = await loadDocument(ctx.tx, version.document_id);
    ctx.permissions.requireOn(document.project_id, "read");
    const signed = await signedFile(ctx, version.file_id);
    if (!signed) throw notFound("That document version was not found.");
    return {
      version,
      file: signed.file,
      download_url: signed.url,
      download_url_expires_at: signed.expiresAt.toISOString(),
    };
  },
});

export const createDocumentVersion = implement(contracts.createDocumentVersion, {
  scope: "handler",
  async handler(ctx, input) {
    const document = await loadDocument(ctx.tx, input.document_id);
    ctx.permissions.requireOn(document.project_id, "write");
    requireNotArchived(document);
    return reserveUpload(ctx, {
      documentId: document.id,
      projectId: document.project_id,
      contentType: input.content_type,
      sizeBytes: input.size_bytes,
    });
  },
});

/**
 * An upload for a file to add to a case, before any document exists (docs/documents.md): the file
 * is refused here when it is empty or larger than the product reads in the request, and a browser
 * that names no type sends it as the type the emailed page uses.
 */
export const createUpload = implement(contracts.createUpload, {
  scope: "project",
  async handler(ctx, input) {
    checkFileSize(input.size_bytes, MAX_PDF_READ_BYTES);
    return reserveUpload(ctx, {
      documentId: null,
      projectId: input.project_id,
      contentType: input.content_type.trim() || UNKNOWN_CONTENT_TYPE,
      sizeBytes: input.size_bytes,
    });
  },
});

export const confirmDocumentVersion = implement(contracts.confirmDocumentVersion, {
  scope: "handler",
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

export const listSourceItems = implement(contracts.listSourceItems, {
  scope: "organization",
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

export const importSourceItem = implement(contracts.importSourceItem, {
  scope: "handler",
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

export const getRendition = implement(contracts.getRendition, {
  scope: "handler",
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
  listDocuments,
  getDocument,
  createDocument,
  updateDocument,
  archiveDocument,
  listDocumentVersions,
  getDocumentVersion,
  createDocumentVersion,
  createUpload,
  confirmDocumentVersion,
  getRendition,
  listSourceItems,
  importSourceItem,
];
