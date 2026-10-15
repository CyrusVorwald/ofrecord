import { sql } from "drizzle-orm";
import { recordFile } from "../documents/files.ts";
import { sha256Hex } from "../hash.ts";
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
