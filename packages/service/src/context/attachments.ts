import {
  type ContextAccess,
  type ContextCandidate,
  type ContextSourcePort,
  isPortError,
} from "@ofrecord/ports";
import { MAX_UPLOAD_BYTES } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import {
  pendingUpload,
  putAndReadBack,
  type ReadBack,
  recordFile,
  reservePendingUpload,
} from "../documents/files.ts";
import { ensureDocumentType, insertDocument, insertVersion } from "../documents/operations.ts";
import { isServiceError } from "../errors.ts";
import type { OperationContext, ServiceDeps } from "../registry/definition.ts";
import { one } from "../session/index.ts";

/**
 * A mail's attachments become Documents through the documents' own path (docs/documents.md): the
 * bytes stored and read back outside any transaction, then a File, a Document of the type "Mail
 * attachment" in the Case's Project, and its Version, whose source is the app and whose item is the
 * attachment. A person adds one as Evidence as any Document is added; linking alone puts nothing on
 * the record (ADR 0014, section 7). The same file kept twice, from two mailboxes, is one Document.
 */
const MAIL_ATTACHMENT_TYPE = { slug: "mail-attachment", name: "Mail attachment" } as const;

/** At most this many files are kept from one item. */
const ATTACHMENTS_MAX = 20;

export interface FetchedAttachment extends ReadBack {
  attachmentId: string;
  fileId: string;
  key: string;
  name: string;
}

/** Runs `fn` in a short transaction of the reader's: the caller's own, or the worker's. */
type InTransaction = <T>(fn: (ctx: OperationContext) => Promise<T>) => Promise<T>;

/**
 * Reads and stores each attachment the item carries, before the transaction that keeps them opens.
 * Each is first reserved as an upload in a short transaction of its own (docs/documents.md,
 * Processing), so bytes no commit keeps are removed with the abandoned uploads whatever ends the
 * request: a refusal, a crash, or a rehearsal's rollback before the real run. One that is empty,
 * past the upload maximum, gone, or refused is left out, so a thread still links when one file
 * cannot be read.
 */
export async function fetchAttachments(
  deps: Pick<ServiceDeps, "ports">,
  inTransaction: InTransaction,
  from: {
    port: ContextSourcePort;
    access: ContextAccess | undefined;
    projectId: string;
  },
  candidate: ContextCandidate,
): Promise<FetchedAttachment[]> {
  const read = from.port.attachment;
  if (!read || !from.access) return [];
  const access = from.access;
  const wanted = (candidate.attachments ?? [])
    .slice(0, ATTACHMENTS_MAX)
    .filter((a) => a.sizeBytes > 0 && a.sizeBytes <= MAX_UPLOAD_BYTES);
  if (!wanted.length) return [];
  const reserved = await inTransaction(async (ctx) => {
    const out = [];
    for (const a of wanted)
      out.push(
        await reservePendingUpload(ctx, {
          documentId: null,
          projectId: from.projectId,
          contentType: a.contentType,
          sizeBytes: a.sizeBytes,
          originalName: a.name,
        }),
      );
    return out;
  });
  const fetched: FetchedAttachment[] = [];
  for (const [i, a] of wanted.entries()) {
    const { id: fileId, key } = reserved[i] as { id: string; key: string };
    try {
      const file = await read({ access, externalId: candidate.externalId, attachmentId: a.id });
      const stored = await putAndReadBack(deps.ports, key, file.body, file.contentType, true);
      fetched.push({ ...stored, attachmentId: a.id, fileId, key, name: file.name });
    } catch (error) {
      if (!isPortError(error) && !isServiceError(error, "invalid")) throw error;
    }
  }
  return fetched;
}

/**
 * Keeps each fetched attachment as a Document in the Project, unless the same file already is, and
 * confirms its reserved upload, so the sweep leaves its bytes to its File. One not kept stays
 * unconfirmed, and the sweep removes its bytes.
 */
export async function keepAttachments(
  ctx: OperationContext,
  projectId: string,
  source: string,
  files: readonly FetchedAttachment[],
): Promise<number> {
  if (!files.length) return 0;
  await ensureDocumentType(ctx, MAIL_ATTACHMENT_TYPE);
  let kept = 0;
  for (const f of files) {
    const already = await one<{ id: string }>(
      ctx.tx,
      sql`SELECT v.id FROM document_versions v JOIN files fl ON fl.id = v.file_id
           WHERE v.project_id = ${projectId} AND v.source = ${source} AND fl.sha256 = ${f.sha256} LIMIT 1`,
    );
    if (already) {
      ctx.afterCommit(() => ctx.ports.storage.delete(f.key));
      continue;
    }
    await pendingUpload(ctx, { fileId: f.fileId, documentId: null }, { confirm: true });
    const fileId = await recordFile(ctx, { ...f, originalName: f.name });
    const document = await insertDocument(ctx, {
      projectId,
      documentTypeSlug: MAIL_ATTACHMENT_TYPE.slug,
      name: f.name.slice(0, 200),
    });
    await insertVersion(ctx, document, {
      fileId,
      originalName: f.name,
      source,
      sourceItemId: f.attachmentId.slice(0, 500),
      sourceVersion: f.sha256,
      sourceAccount: ctx.actor.id,
      extracted: f.extracted,
    });
    kept += 1;
  }
  return kept;
}
