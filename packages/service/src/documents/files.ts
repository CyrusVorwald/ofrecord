import { uuidv7 } from "@ofrecord/db/ids";
import { count } from "@ofrecord/engine";
import { type ExtractedText, isPortError, type Ports, type StoragePort } from "@ofrecord/ports";
import type { FileInfo } from "@ofrecord/schemas";
import { fileName, MAX_UPLOAD_BYTES } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { invalid, invalidFields, refused, ServiceError } from "../errors.ts";
import { hashingStream } from "../hash.ts";
import type { OperationContext } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { lockTx, uuidArray } from "../sql.ts";

/**
 * Files and the uploads that become them (docs/documents.md; docs/data-model.md). A File is stored
 * bytes under `<organization>/<id>` with their hash; the same bytes within an Organization are one
 * File, found by lookup. An upload is a `pending_uploads` row from the signed URL until it is
 * confirmed, so the worker can remove one that never was. A File never sits in memory twice: bytes
 * that arrive as a stream are stored as they stream, then read back once, through the hash into
 * the text.
 */
const UPLOAD_TTL_SECONDS = 15 * 60;
/** A reserved upload outlives its signed URL by this much, so a slow confirm still finds it. */
const UPLOAD_ROW_GRACE_SECONDS = 60 * 60;
const DOWNLOAD_TTL_SECONDS = 5 * 60;
/**
 * An upload a new case's form holds is kept this long after its reservation, and after each save
 * of the form's kept draft that names it (wave 7; docs/documents.md, Processing).
 */
const INTAKE_UPLOAD_KEPT_SECONDS = 24 * 60 * 60;
/** How many abandoned uploads one maintenance pass removes. */
const UPLOAD_PURGE_LIMIT = 500;

/** "240 KB", "2.4 MB": a size as a page says it, in units of 1024 bytes. */
export function fileSizeText(bytes: number): string {
  if (bytes < 1024) return count(bytes, "byte");
  const kb = Math.round(bytes / 1024);
  if (kb < 1024) return `${kb} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? Math.round(mb * 10) / 10 : Math.round(mb)} MB`;
}

/** The type a file is stored as when its sender names none. */
export const UNKNOWN_CONTENT_TYPE = "application/octet-stream";

const sizeIssue = (message: string, details: Record<string, unknown> = {}) =>
  new ServiceError("invalid", message, { ...details, issues: [{ path: ["size_bytes"], message }] });

/** A file over `max`; `details.too_large` lets a page answer 413. */
export const fileTooLarge = (max: number) =>
  sizeIssue(`Choose a file up to ${fileSizeText(max)}.`, { too_large: true });

/** Refuses an empty file or one over `max` before any of its bytes move. */
function checkFileSize(sizeBytes: number, max: number): void {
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
export const fileKey = (organizationId: string, fileId: string) => `${organizationId}/${fileId}`;

/**
 * A File the session can see with these bytes' hash, the oldest first. The hash stays locked within
 * the Organization until the transaction ends, so two writers of the same bytes at once record one
 * File: the second waits, then finds the first's. Another Organization's same bytes never wait.
 */
async function fileByHash(ctx: OperationContext, sha256: string) {
  await lockTx(ctx.tx, "file", `${ctx.session.organizationId}:${sha256}`);
  return one<{ id: string; storage_key: string }>(
    ctx.tx,
    sql`SELECT id, storage_key FROM files WHERE sha256 = ${sha256} ORDER BY id LIMIT 1`,
  );
}

/**
 * Uploaded bytes as read back before a transaction opens: their type, hash, size, and text; no text
 * when its extraction is left to the processing job.
 */
export interface ReadBack {
  contentType: string;
  sha256: string;
  size: number;
  extracted?: ExtractedText | undefined;
}

/**
 * Refuses an upload that is not there to add: a 422, so a job must not throw it for an upload that
 * may still arrive, since the worker ends a job at its first try on a refusal below 500 (`retryOf`).
 */
export const uploadMissing = (message = "That upload was not found. Start the upload again.") =>
  refused({ code: "upload-missing", message });

/**
 * Stored bytes read back once, outside any transaction, so a large or slow file holds no lock: the
 * one read passes through the hash to the text, and the hash then reads what extraction left.
 * Refused when nothing is stored under the key, or it is empty. Given `retryLater`, a failure worth
 * trying again leaves the text to the processing job rather than refusing; a file bound in the
 * same request needs its text now.
 */
export async function readStoredFile(
  ports: Pick<Ports, "storage" | "documentProcessing">,
  key: string,
  contentType: string,
  retryLater?: false,
): Promise<ReadBack & { extracted: ExtractedText }>;
export async function readStoredFile(
  ports: Pick<Ports, "storage" | "documentProcessing">,
  key: string,
  contentType: string,
  retryLater: boolean,
): Promise<ReadBack>;
export async function readStoredFile(
  ports: Pick<Ports, "storage" | "documentProcessing">,
  key: string,
  contentType: string,
  retryLater = false,
): Promise<ReadBack> {
  const body = await ports.storage.read(key);
  if (!body) throw uploadMissing("The upload has not arrived yet.");
  const read = hashingStream(body);
  const extracted = await ports.documentProcessing
    .extractText({ body: read.stream, contentType })
    .catch(async (error: unknown) => {
      if (retryLater && isPortError(error, "provider_error")) return undefined;
      await read.cancel(error).catch(() => {});
      throw error;
    });
  const hashed = await read.rest();
  if (!hashed.size) throw invalid("The file is empty.");
  return { contentType, ...hashed, extracted };
}

/** A reserved upload as a read of it finds it: where its bytes are, and what `read-upload` read. */
export interface PendingRead {
  storage_key: string;
  content_type: string;
  original_name: string | null;
  sha256: string | null;
  read_size: number | null;
  read_text: string | null;
}

export const pendingReadColumns = sql`storage_key, content_type, original_name, sha256, read_size::float8 AS read_size, read_text`;

/**
 * What `read-upload` read of an upload when its bytes arrived (wave 7): its hash, size, and text,
 * a format with none read as unsupported; undefined for an upload not read yet.
 */
export const readOf = (row: PendingRead): ReadBack | undefined =>
  row.sha256 === null
    ? undefined
    : {
        contentType: row.content_type,
        sha256: row.sha256,
        size: row.read_size ?? 0,
        extracted: row.read_text === null ? { unsupported: true } : { text: row.read_text },
      };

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
  const existing = await fileByHash(ctx, input.sha256);
  if (existing) {
    // The duplicate bytes go once the transaction holds; a rollback keeps them for the retry.
    if (existing.storage_key !== input.key)
      ctx.afterCommit(() => ctx.ports.storage.delete(input.key));
    return existing.id;
  }
  await ctx.tx.execute(
    sql`INSERT INTO files (id, organization_id, storage_key, sha256, size_bytes, content_type, original_name, channel, created_at, created_by_actor_id)
        VALUES (${input.fileId}, ${ctx.session.organizationId}, ${input.key}, ${input.sha256}, ${input.size}, ${input.contentType}, ${fileName(input.originalName)}, ${ctx.channel}, ${ctx.now}, ${ctx.actor.id})`,
  );
  return input.fileId;
}

/** What a capped put stored: its size and SHA-256, counted and hashed as the bytes streamed. */
export interface Stored {
  size: number;
  sha256: string;
}

/**
 * Stores a stream under `key`, counting and hashing it as it goes. A stream past `max` bytes is
 * refused as it arrives, whatever its source promised, so an adapter's own cap is a second defence,
 * not the only one. If anything fails the bytes are deleted; a delete that fails too leaves them to
 * the sweep of unconfirmed uploads where a reserved upload names the key.
 */
export async function putCapped(
  ports: Pick<Ports, "storage">,
  key: string,
  body: ReadableStream<Uint8Array>,
  contentType: string,
  max = MAX_UPLOAD_BYTES,
): Promise<Stored> {
  let size = 0;
  const capped = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > max) controller.error(fileTooLarge(max));
      else controller.enqueue(chunk);
    },
  });
  const hashed = hashingStream(body.pipeThrough(capped));
  try {
    await ports.storage.put(key, hashed.stream, contentType);
    return await hashed.rest();
  } catch (error) {
    // A put that failed before reading it all lets the body go, so its source stops sending.
    await hashed.cancel(error).catch(() => {});
    await ports.storage.delete(key).catch(() => {});
    // An adapter may wrap the stream's own error; past the limit, the refusal is the limit's.
    throw size > max ? fileTooLarge(max) : error;
  }
}

/**
 * Stores a stream under `key` (`putCapped`) and reads it back once, outside any transaction, as
 * `readStoredFile` does. If the read fails the bytes are deleted.
 */
export async function putAndReadBack(
  ports: Pick<Ports, "storage" | "documentProcessing">,
  key: string,
  body: ReadableStream<Uint8Array>,
  contentType: string,
  retryLater = false,
  max = MAX_UPLOAD_BYTES,
): Promise<ReadBack> {
  await putCapped(ports, key, body, contentType, max);
  try {
    return await readStoredFile(ports, key, contentType, retryLater);
  } catch (error) {
    await ports.storage.delete(key).catch(() => {});
    throw error;
  }
}

/**
 * A File's details and a signed download link valid five minutes, named as the File is, with when
 * it lapses; null when the session cannot see the File. The lapse is counted
 * from the clock read before signing, so it is never later than the link's own expiry.
 */
export async function signedFile(
  ctx: Pick<OperationContext, "tx" | "ports" | "clock">,
  fileId: string,
  /** The name the Version that binds the bytes was added under (quality I-5); else the File's first. */
  name?: string,
): Promise<{ file: z.input<typeof FileInfo>; url: string; expiresAt: Date } | null> {
  const row = await one<z.input<typeof FileInfo> & { storage_key: string }>(
    ctx.tx,
    sql`SELECT id, sha256, size_bytes::float8 AS size_bytes, content_type, original_name, storage_key FROM files WHERE id = ${fileId}`,
  );
  if (!row) return null;
  const { storage_key, ...stored } = row;
  const file = { ...stored, original_name: name ?? stored.original_name };
  // Whole seconds, as signed links count them, so a link signed later in the same second lapses
  // no earlier than this says.
  const expiresAt = new Date(
    (Math.floor(ctx.clock.now().getTime() / 1000) + DOWNLOAD_TTL_SECONDS) * 1000,
  );
  const url = await ctx.ports.storage.signedDownloadUrl({
    key: storage_key,
    ttlSeconds: DOWNLOAD_TTL_SECONDS,
    filename: file.original_name,
  });
  return { file, url, expiresAt };
}

/** Refuses a new Version for an archived Document. */
export function requireNotArchived(document: { archived_at: unknown }): void {
  const message = "An archived document takes no new versions.";
  if (document.archived_at) throw refused({ code: "document-archived", message });
}

/**
 * Reserves an upload before its bytes arrive (docs/documents.md, Processing: abandoned uploads are
 * cleaned up by a job). The row's id is the File id in the storage key; `documentId` is null for
 * an emailed upload, whose Document is created when it is added. The row expires an hour after
 * the signed URL does.
 */
export async function reservePendingUpload(
  ctx: OperationContext,
  input: {
    documentId: string | null;
    projectId: string | null;
    contentType: string;
    sizeBytes: number;
    /** `intake`: a file a new case's form holds, kept 24 hours rather than an hour (wave 7). */
    purpose?: "intake" | undefined;
    originalName?: string | undefined;
  },
): Promise<{ id: string; key: string }> {
  const id = uuidv7();
  const key = fileKey(ctx.session.organizationId, id);
  const kept =
    input.purpose === "intake"
      ? INTAKE_UPLOAD_KEPT_SECONDS
      : UPLOAD_TTL_SECONDS + UPLOAD_ROW_GRACE_SECONDS;
  const expiresAt = new Date(ctx.now.getTime() + kept * 1000);
  const name = input.originalName === undefined ? null : fileName(input.originalName);
  await ctx.tx.execute(
    sql`INSERT INTO pending_uploads (id, organization_id, project_id, document_id, storage_key, content_type, size_bytes, expires_at, purpose, original_name, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${input.projectId}, ${input.documentId}, ${key}, ${input.contentType}, ${input.sizeBytes}, ${expiresAt}, ${input.purpose ?? null}, ${name}, ${ctx.actor.id})`,
  );
  return { id, key };
}

/**
 * Reserves an upload and signs the link its bytes go to, as `create-document-version` and
 * `create-upload` answer it: a file that is empty or over `MAX_UPLOAD_BYTES` is refused first, and
 * the link takes this type, at most this size, once.
 */
export async function reserveUpload(
  ctx: OperationContext,
  input: Parameters<typeof reservePendingUpload>[1],
) {
  checkFileSize(input.sizeBytes, MAX_UPLOAD_BYTES);
  const reserved = await reservePendingUpload(ctx, input);
  const { expiresAt, ...upload } = await ctx.ports.storage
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
  return { file_id: reserved.id, upload: { ...upload, expires_at: expiresAt.toISOString() } };
}

/**
 * The caller's own reserved upload, its storage key and type; given `confirm`, marked confirmed
 * under its row lock, as a version or a file added to a case records it. Only its creator sees the
 * row, so another person's upload is missing, as is one for another Document, and so is an expired
 * one: the worker's purge is about to remove it, and its bytes with
 * it. The lock is what keeps the purge from treating a confirmed upload as abandoned: a purge that
 * reaches the row waits for this transaction and then sees it confirmed. Expiry is judged by the
 * clock that set `expires_at`; the purge judges it by the database's, an hour of grace later than
 * the signed URL, which covers any skew between the two.
 */
export async function pendingUpload(
  ctx: OperationContext,
  input: { fileId: string; documentId: string | null },
  options: { confirm: boolean },
): Promise<{ key: string; contentType: string }> {
  const row = await one<{
    document_id: string | null;
    storage_key: string;
    content_type: string;
    confirmed_at: Date | null;
  }>(
    ctx.tx,
    sql`SELECT document_id, storage_key, content_type, confirmed_at FROM pending_uploads
         WHERE id = ${input.fileId} AND expires_at > ${ctx.now}${options.confirm ? sql` FOR UPDATE` : sql``}`,
  );
  if (!row || row.document_id !== input.documentId) throw uploadMissing();
  if (row.confirmed_at) {
    throw refused({ code: "upload-confirmed", message: "That upload was already recorded." });
  }
  if (options.confirm) {
    await ctx.tx.execute(
      sql`UPDATE pending_uploads SET confirmed_at = ${ctx.now} WHERE id = ${input.fileId}`,
    );
  }
  return { key: row.storage_key, contentType: row.content_type };
}

/**
 * Keeps the caller's intake uploads a kept draft names 24 hours from now (wave 7): each save of a new
 * case's form moves them, so a draft opened daily keeps its files. Uploads already added, another
 * person's, or another purpose's are left as they are.
 */
export async function keepIntakeUploads(ctx: OperationContext, fileIds: readonly string[]) {
  if (!fileIds.length) return;
  const until = new Date(ctx.now.getTime() + INTAKE_UPLOAD_KEPT_SECONDS * 1000);
  await ctx.tx.execute(
    sql`UPDATE pending_uploads SET expires_at = ${until}
         WHERE id = ANY(${uuidArray(fileIds)}) AND purpose = 'intake' AND confirmed_at IS NULL
           AND created_by_actor_id = ${ctx.actor.id} AND expires_at > ${ctx.now} AND expires_at < ${until}`,
  );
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
