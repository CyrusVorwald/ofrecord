import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { recordFile, reservePendingUpload } from "../documents/files.ts";
import { sha256Hex } from "../hash.ts";
import type { OperationContext } from "../registry/definition.ts";

/** Opens a transaction of its own: a job's `worker.transaction`, or a request's `runAs` in its `prepare`. */
type OwnTransaction = <T>(fn: (ctx: OperationContext) => Promise<T>) => Promise<T>;

/** A place for bytes, reserved in a commit of its own (`reserveStored`) and confirmed by `storeReserved`. */
export interface Reserved {
  id: string;
  key: string;
  contentType: string;
}

/**
 * Records stored bytes as a File in the place reserved for them and confirms the reservation, so
 * the sweep keeps them; bytes another File already holds are left unconfirmed, for the sweep. `body`
 * is the bytes, or their SHA-256 and size when they were streamed to storage.
 */
export async function storeReserved(
  ctx: OperationContext,
  reserved: Reserved,
  body: Uint8Array | { sha256: string; size: number },
  meta: { originalName: string },
): Promise<{ id: string; sha256: string }> {
  // Bytes streamed to storage were hashed as they went (an export); bytes in hand are hashed here.
  const hashed =
    body instanceof Uint8Array ? { sha256: sha256Hex(body), size: body.byteLength } : body;
  // A failure here rolls back, and the bytes go at once; a process that dies leaves them to the sweep.
  ctx.onRollback(() => ctx.ports.storage.delete(reserved.key));
  const fileId = await recordFile(ctx, {
    fileId: reserved.id,
    key: reserved.key,
    contentType: reserved.contentType,
    ...hashed,
    ...meta,
  });
  if (fileId === reserved.id)
    await ctx.tx.execute(
      sql`UPDATE pending_uploads SET confirmed_at = ${ctx.now} WHERE id = ${reserved.id}`,
    );
  return { id: fileId, sha256: hashed.sha256 };
}

/**
 * Reserves bytes' place in a commit of its own, before they are stored, so a process that dies
 * before the last commit leaves them to the sweep of unconfirmed uploads, never orphaned in storage
 * (wave 5 quality: a worker killed there kept the blob; service B-2: a hold's export of private
 * notes, stored in the request's own transaction, did the same). Every caller that stores bytes it
 * made reserves through here. `sizeBytes` is their size when known before they are made, else 0.
 */
export async function reserveStored(
  transaction: OwnTransaction,
  input: { projectId: string | null; contentType: string; sizeBytes: number },
): Promise<Reserved> {
  const reserved = await transaction((ctx) =>
    reservePendingUpload(ctx, { documentId: null, ...input }),
  );
  return { ...reserved, contentType: input.contentType };
}

/** Reserves bytes' place (`reserveStored`), then stores them outside any transaction. */
export async function putReserved(
  transaction: OwnTransaction,
  storage: OperationContext["ports"]["storage"],
  body: Uint8Array,
  input: { projectId: string | null; contentType: string },
): Promise<Reserved> {
  const reserved = await reserveStored(transaction, { ...input, sizeBytes: body.byteLength });
  await storage.put(reserved.key, body, reserved.contentType);
  return reserved;
}

/**
 * Bytes on their way to storage as they are made: hashed and counted as they pass, and refused
 * past `limit` with `over()`, which ends the upload. A write waits for storage to take the chunk,
 * so the bytes are made as fast as they are stored.
 */
export function archiveSink(limit: number, over: () => Error) {
  const hash = createHash("sha256");
  let size = 0;
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  return {
    readable,
    async write(chunk: Uint8Array) {
      size += chunk.byteLength;
      if (size > limit) throw over();
      hash.update(chunk);
      await writer.write(chunk);
    },
    close: () => writer.close(),
    abort: (reason: unknown) => writer.abort(reason).catch(() => undefined),
    stored: () => ({ sha256: hash.digest("hex"), size }),
  };
}

/**
 * Streams bytes to storage as `make` writes them (runtime audit R2-6, quality B-3), in a place
 * reserved first in a commit of its own, its size unknown: an export's ZIP or a package's. Past
 * `limit` the write throws `over()`. When `make` or the upload fails, the upload ends unfinished,
 * whatever storage kept of it is left unconfirmed for the sweep, and the error is thrown again.
 * Answers the place, the bytes' SHA-256 and size for `storeReserved`, and what `make` answered.
 */
export async function putStreamed<T>(
  transaction: OwnTransaction,
  storage: OperationContext["ports"]["storage"],
  input: { projectId: string | null; contentType: string; limit: number; over: () => Error },
  make: (write: (chunk: Uint8Array) => Promise<void>) => Promise<T>,
): Promise<{ reserved: Reserved; stored: { sha256: string; size: number }; made: T }> {
  const reserved = await reserveStored(transaction, {
    projectId: input.projectId,
    contentType: input.contentType,
    sizeBytes: 0,
  });
  const sink = archiveSink(input.limit, input.over);
  const upload = storage.put(reserved.key, sink.readable, reserved.contentType).then(
    () => null,
    (error: unknown) => error ?? new Error("The bytes could not be stored."),
  );
  try {
    const made = await make(sink.write);
    await sink.close();
    const failed = await upload;
    if (failed) throw failed;
    return { reserved, stored: sink.stored(), made };
  } catch (error) {
    await sink.abort(error);
    await upload;
    throw error;
  }
}
