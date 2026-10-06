import { uuidv7 } from "@ofrecord/db/ids";
import { type ExtractedText, isPortError, type Ports, type StoragePort } from "@ofrecord/ports";
import type { FileInfo } from "@ofrecord/schemas";
import { fileName } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { invalid, invalidFields, refused, ServiceError } from "../errors.ts";
import { sha256Hex, sha256Of } from "../hash.ts";
import type { OperationContext } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";

/**
 * Files and the uploads that become them (docs/documents.md; docs/data-model.md). A File is stored
 * bytes under `<organization>/<id>` with their hash; the same bytes within an Organization are one
 * File, found by lookup. An upload is a `pending_uploads` row from the signed URL until it is
 * confirmed, so the worker can remove one that never was. A File never sits in memory twice: bytes
 * that arrive as a stream are stored as they stream and hashed from the stored object.
 */
const UPLOAD_TTL_SECONDS = 15 * 60;
/** A reserved upload outlives its signed URL by this much, so a slow confirm still finds it. */
const UPLOAD_ROW_GRACE_SECONDS = 60 * 60;
const DOWNLOAD_TTL_SECONDS = 5 * 60;
/** How many abandoned uploads one maintenance pass removes. */
const UPLOAD_PURGE_LIMIT = 500;

/** "240 KB", "2.4 MB": a size as a page says it, in units of 1024 bytes. */
export function fileSizeText(bytes: number): string {
  if (bytes < 1024) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  const kb = Math.round(bytes / 1024);
  if (kb < 1024) return `${kb} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? Math.round(mb * 10) / 10 : Math.round(mb)} MB`;
}

/** The type a file is stored as when its sender names none. */
export const UNKNOWN_CONTENT_TYPE = "application/octet-stream";

const sizeIssue = (message: string, details: Record<string, unknown> = {}) =>
  new ServiceError("invalid", message, {
    ...details,
    issues: [{ path: ["size_bytes"], message }],
  });

/** A file over `max`; `details.too_large` lets a page answer 413. */
export const fileTooLarge = (max: number) =>
  sizeIssue(`Choose a file up to ${fileSizeText(max)}.`, { too_large: true });

/** Refuses an empty file or one over `max` before any of its bytes move. */
export function checkFileSize(sizeBytes: number, max: number): void {
  if (sizeBytes <= 0) throw sizeIssue("The file is empty.");
  if (sizeBytes > max) throw fileTooLarge(max);
}

/** The kinds of file the product accepts, as a person names them. */
const fileKinds: Record<string, string> = {
  "application/pdf": "PDF",
  "text/plain": "Text",
  "text/markdown": "Markdown",
  "text/csv": "CSV",
  "application/json": "JSON",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel workbook",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PowerPoint",
  "image/png": "PNG image",
  "image/jpeg": "JPEG image",
};

/** "PDF, 240 KB": a File's kind and size; a kind the product does not name is "File". */
export const fileText = (contentType: string, bytes: number): string =>
  `${fileKinds[contentType.split(";")[0]?.trim().toLowerCase() ?? ""] ?? "File"}, ${fileSizeText(bytes)}`;

/**
 * "Version 2, replaces version 1": a bound Version as a person reads it, when its Document has more
 * than one; null for a Document with one Version. `replaces` is the version of the same Document
 * the item superseded, if any.
 */
export function versionText(item: {
  version_number: number | null;
  document_version_id: string | null;
  current_version_id: string | null;
  replaces_version_number: number | null;
}): string | null {
  const n = item.version_number;
  if (n === null || (n === 1 && item.current_version_id === item.document_version_id)) return null;
  const replaces = item.replaces_version_number;
  return replaces === null ? `Version ${n}` : `Version ${n}, replaces version ${replaces}`;
}

/** Where a File's bytes are stored. */
const fileKey = (organizationId: string, fileId: string) => `${organizationId}/${fileId}`;

/**
 * A File the session can see with these bytes' hash, the oldest first. The hash stays locked until
 * the transaction ends, so two writers of the same bytes at once record one File: the second waits,
 * then finds the first's.
 */
async function fileByHash(tx: Tx, sha256: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`file:${sha256}`}))`);
  return one<{ id: string; storage_key: string }>(
    tx,
    sql`SELECT id, storage_key FROM files WHERE sha256 = ${sha256} ORDER BY id LIMIT 1`,
  );
}

/**
 * The hash and size of stored bytes, read back once; null when nothing is stored under the key, or
 * nothing but an empty file, which the product never accepts.
 */
async function hashStored(
  storage: StoragePort,
  key: string,
): Promise<{ sha256: string; size: number } | null> {
  const body = await storage.read(key);
  const hashed = body && (await sha256Of(body));
  return hashed?.size ? hashed : null;
}

/** Uploaded bytes as read back before a transaction opens: their type, hash, size, and text. */
export interface ReadBack {
  contentType: string;
  sha256: string;
  size: number;
  extracted: ExtractedText;
}

/** Refuses an upload that is not there to add. */
export const uploadMissing = (message = "That upload was not found. Start the upload again.") =>
  refused({ code: "upload-missing", message });

/**
 * Stored bytes read back, hashed, and their text extracted, outside any transaction, so a large or
 * slow file holds no lock; refused when nothing is stored under the key.
 */
export async function readStoredFile(
  ports: Pick<Ports, "storage" | "documentProcessing">,
  key: string,
  contentType: string,
): Promise<ReadBack> {
  const hashed = await hashStored(ports.storage, key);
  const forText = hashed && (await ports.storage.read(key));
  if (!hashed || !forText) throw uploadMissing("The upload has not arrived yet.");
  const extracted = await ports.documentProcessing.extractText({ body: forText, contentType });
  return { contentType, ...hashed, extracted };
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
  const existing = await fileByHash(ctx.tx, input.sha256);
  if (existing) {
    // The duplicate bytes go once the transaction holds; a rollback keeps them for the retry.
    if (existing.storage_key !== input.key)
      ctx.afterCommit(() => ctx.ports.storage.delete(input.key));
    return existing.id;
  }
  await ctx.tx.execute(
    sql`INSERT INTO files (id, organization_id, storage_key, sha256, size_bytes, content_type, original_name, channel, created_by_actor_id)
        VALUES (${input.fileId}, ${ctx.session.organizationId}, ${input.key}, ${input.sha256}, ${input.size}, ${input.contentType}, ${fileName(input.originalName)}, ${ctx.channel}, ${ctx.actor.id})`,
  );
  return input.fileId;
}

/**
 * Stores bytes as a File and answers it. Bytes in hand are hashed first, and a File with the same
 * hash is reused before anything is stored. A stream is stored as it arrives, then hashed from the
 * stored object, so it is never held in memory; a File with the same hash is then reused and the
 * duplicate bytes go once the transaction holds. The stored bytes go if the transaction rolls back.
 */
export async function storeFile(
  ctx: OperationContext,
  body: Uint8Array | ReadableStream<Uint8Array>,
  meta: { contentType: string; originalName: string },
): Promise<{ id: string; sha256: string; size: number }> {
  const inHand =
    body instanceof Uint8Array ? { sha256: sha256Hex(body), size: body.byteLength } : null;
  if (inHand) {
    const existing = await fileByHash(ctx.tx, inHand.sha256);
    if (existing) return { id: existing.id, ...inHand };
  }
  const fileId = uuidv7();
  const key = fileKey(ctx.session.organizationId, fileId);
  ctx.onRollback(() => ctx.ports.storage.delete(key));
  await ctx.ports.storage.put(key, body, meta.contentType);
  const hashed = inHand ?? (await hashStored(ctx.ports.storage, key));
  // Just stored, so nothing read back means an empty file.
  if (!hashed) throw invalid("The file is empty.");
  const id = await recordFile(ctx, { fileId, key, ...hashed, ...meta });
  return { id, ...hashed };
}

/**
 * A File's details and a signed download link valid five minutes, named `filename` or the File's
 * own name, with when it lapses; null when the session cannot see the File. The lapse is counted
 * from the clock read before signing, so it is never later than the link's own expiry.
 */
export async function signedFile(
  ctx: Pick<OperationContext, "tx" | "ports" | "clock">,
  fileId: string,
  filename?: string,
): Promise<{ file: z.input<typeof FileInfo>; url: string; expiresAt: Date } | null> {
  const row = await one<z.input<typeof FileInfo> & { storage_key: string }>(
    ctx.tx,
    sql`SELECT id, sha256, size_bytes::float8 AS size_bytes, content_type, original_name, storage_key FROM files WHERE id = ${fileId}`,
  );
  if (!row) return null;
  const { storage_key, ...file } = row;
  // Whole seconds, as signed links count them, so a link signed later in the same second lapses
  // no earlier than this says.
  const expiresAt = new Date(
    (Math.floor(ctx.clock.now().getTime() / 1000) + DOWNLOAD_TTL_SECONDS) * 1000,
  );
  const url = await ctx.ports.storage.signedDownloadUrl({
    key: storage_key,
    ttlSeconds: DOWNLOAD_TTL_SECONDS,
    filename: filename ?? file.original_name,
  });
  return { file, url, expiresAt };
}

/** Refuses a new Version for an archived Document. */
export function requireNotArchived(document: { archived_at: unknown }): void {
  if (document.archived_at)
    throw refused({
      code: "document-archived",
      message: "An archived document takes no new versions.",
    });
}

/**
 * Reserves an upload before its bytes arrive (docs/documents.md, Processing: abandoned uploads are
 * cleaned up by a job). The row's id is the File id in the storage key; `documentId` is null for
 * an emailed upload, whose Document is created when it is attached. The row expires an hour after
 * the signed URL does.
 */
export async function reservePendingUpload(
  ctx: OperationContext,
  input: {
    documentId: string | null;
    projectId: string | null;
    contentType: string;
    sizeBytes: number;
  },
): Promise<{ id: string; key: string }> {
  const id = uuidv7();
  const key = fileKey(ctx.session.organizationId, id);
  const expiresAt = new Date(
    ctx.now.getTime() + (UPLOAD_TTL_SECONDS + UPLOAD_ROW_GRACE_SECONDS) * 1000,
  );
  await ctx.tx.execute(
    sql`INSERT INTO pending_uploads (id, organization_id, project_id, document_id, storage_key, content_type, size_bytes, expires_at, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${input.projectId}, ${input.documentId}, ${key}, ${input.contentType}, ${input.sizeBytes}, ${expiresAt}, ${ctx.actor.id})`,
  );
  return { id, key };
}

/**
 * Reserves an upload and signs the link its bytes go to, as `create-document-version` and
 * `create-upload` answer it: the link takes this type, at most this size, once.
 */
export async function reserveUpload(
  ctx: OperationContext,
  input: Parameters<typeof reservePendingUpload>[1],
) {
  const reserved = await reservePendingUpload(ctx, input);
  const upload = await ctx.ports.storage
    .signedUploadUrl({
      key: reserved.key,
      contentType: input.contentType,
      maxSizeBytes: input.sizeBytes,
      ttlSeconds: UPLOAD_TTL_SECONDS,
    })
    .catch((error: unknown) => {
      if (!isPortError(error, "invalid_input")) throw error;
      throw invalidFields([{ path: ["content_type"], message: "That file type is not valid." }]);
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
}

/**
 * Marks the caller's own reserved upload confirmed, under its row lock, and answers its storage
 * key and type. Only its creator sees the row, so another person's upload is missing, as is one for another
 * Document, and so is an expired one: the worker's purge is about to remove it, and its bytes with
 * it. The lock is what keeps the purge from treating a confirmed upload as abandoned: a purge that
 * reaches the row waits for this transaction and then sees it confirmed. Expiry is judged by the
 * clock that set `expires_at`; the purge judges it by the database's, an hour of grace later than
 * the signed URL, which covers any skew between the two.
 */
export async function confirmPendingUpload(
  ctx: OperationContext,
  input: { fileId: string; documentId: string | null },
): Promise<{ key: string; contentType: string }> {
  const row = await one<{
    id: string;
    document_id: string | null;
    storage_key: string;
    content_type: string;
    confirmed_at: Date | null;
  }>(
    ctx.tx,
    sql`SELECT id, document_id, storage_key, content_type, confirmed_at FROM pending_uploads
         WHERE id = ${input.fileId} AND expires_at > ${ctx.now} FOR UPDATE`,
  );
  if (!row || row.document_id !== input.documentId) throw uploadMissing();
  if (row.confirmed_at) {
    throw refused({ code: "upload-confirmed", message: "That upload was already recorded." });
  }
  await ctx.tx.execute(
    sql`UPDATE pending_uploads SET confirmed_at = ${ctx.now} WHERE id = ${row.id}`,
  );
  return { key: row.storage_key, contentType: row.content_type };
}

/**
 * Reads stored bytes back, hashes them, and records their File, reusing a File the caller can see
 * with the same hash. Refuses when nothing is stored under the key yet.
 */
export async function recordUpload(
  ctx: OperationContext,
  input: { fileId: string; key: string; contentType: string; originalName: string },
): Promise<string> {
  const hashed = await hashStored(ctx.ports.storage, input.key);
  if (!hashed) throw uploadMissing("The upload has not arrived yet.");
  return recordFile(ctx, { ...input, ...hashed });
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
