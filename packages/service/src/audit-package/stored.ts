import { sql } from "drizzle-orm";
import { recordFile, reservePendingUpload } from "../documents/files.ts";
import { sha256Hex } from "../hash.ts";
import type { WorkerView } from "../jobs/kind.ts";
import type { OperationContext } from "../registry/definition.ts";

/**
 * Records stored bytes as a File in the place reserved for them and confirms the reservation, so
 * the sweep keeps them; bytes another File already holds are left unconfirmed, for the sweep.
 */
export async function storeReserved(
  ctx: OperationContext,
  reserved: { id: string; key: string },
  body: Uint8Array,
  meta: { contentType: string; originalName: string },
): Promise<{ id: string; sha256: string }> {
  const hashed = { sha256: sha256Hex(body), size: body.byteLength };
  // A failure here rolls back, and the bytes go at once; a process that dies leaves them to the sweep.
  ctx.onRollback(() => ctx.ports.storage.delete(reserved.key));
  const fileId = await recordFile(ctx, {
    fileId: reserved.id,
    key: reserved.key,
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
 * Reserves the bytes' place in a commit of its own, then stores them, so a process that dies before
 * the last commit leaves them to the sweep of unconfirmed uploads, never orphaned in storage (wave 5
 * quality: a worker killed there kept the blob). Answers the reservation `storeReserved` confirms.
 */
export async function putZip(
  worker: Pick<WorkerView, "transaction">,
  storage: OperationContext["ports"]["storage"],
  zip: Uint8Array,
  projectId: string | null,
): Promise<{ id: string; key: string }> {
  const contentType = "application/zip";
  const reserved = await worker.transaction((ctx) =>
    reservePendingUpload(ctx, {
      documentId: null,
      projectId,
      contentType,
      sizeBytes: zip.byteLength,
    }),
  );
  await storage.put(reserved.key, zip, contentType);
  return reserved;
}
