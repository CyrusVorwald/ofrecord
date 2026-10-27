import type { OutboundEmail, SendResult } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one } from "../session/index.ts";
import { enqueueFailure, enqueueOpenedCheck, enqueueRenewal } from "./delivery-queue.ts";

/**
 * A notice's outbox (DECISIONS.md, "A notice is sent from its outbox"): the send job stages the
 * message in the transaction that checks the notice and mints its link, and sends it only once that
 * commits, so no provider ever holds a message whose link rolled back. The staged message is sealed
 * through the KMS port, since its link's secret is stored nowhere else, bound to its notice, and
 * cleared as the notice is sent or dropped. A send whose record is lost is sent again exactly as
 * staged, the same link and `Message-ID`, so every copy opens and a client that dedupes shows one.
 */

/** What one send carries: the message, and the emailed link it holds, checked for opening once sent. */
export interface Outgoing {
  message: OutboundEmail;
  link?: { id: string; expiresAt: Date };
}

const Address = z.object({ address: z.string(), name: z.string().exactOptional() });
const Staged = z.object({
  message: z.object({
    to: z.array(Address),
    subject: z.string(),
    text: z.string(),
    html: z.string(),
    headers: z.record(z.string(), z.string()).exactOptional(),
    fromName: z.string().exactOptional(),
    replyTo: Address.exactOptional(),
    reference: z.string().exactOptional(),
  }),
  link: z.object({ id: z.string(), expiresAt: z.coerce.date() }).exactOptional(),
});

const contextOf = (noticeId: string) => ({ purpose: "notice-outbox", notification_id: noticeId });

/** Seals `outgoing` into its notice's row, in the caller's transaction, and answers it. */
export async function stage(
  ctx: OperationContext,
  noticeId: string,
  outgoing: Outgoing,
): Promise<Outgoing> {
  const sealed = await ctx.ports.kms.encrypt({
    plaintext: new TextEncoder().encode(JSON.stringify(outgoing)),
    context: contextOf(noticeId),
  });
  await ctx.tx.execute(
    sql`UPDATE notifications SET sealed_message = ${Buffer.from(sealed).toString("base64url")} WHERE id = ${noticeId}`,
  );
  return outgoing;
}

/** The message staged for a notice that was not sent yet, as it was staged. */
export async function staged(
  ctx: OperationContext,
  noticeId: string,
): Promise<Outgoing | undefined> {
  const row = await one<{ sealed_message: string | null }>(
    ctx.tx,
    sql`SELECT sealed_message FROM notifications WHERE id = ${noticeId}`,
  );
  if (!row?.sealed_message) return undefined;
  const plain = await ctx.ports.kms.decrypt({
    ciphertext: new Uint8Array(Buffer.from(row.sealed_message, "base64url")),
    context: contextOf(noticeId),
  });
  return Staged.parse(JSON.parse(new TextDecoder().decode(plain)));
}

/**
 * Records what the provider said of a staged message, in a transaction of its own after the send,
 * once: sent, by the provider's id, with its link checked for opening when it expires; or, refused
 * at once, dropped as `undeliverable`, its failure recorded by a job. Either clears the stage.
 */
export async function recordSend(
  ctx: OperationContext,
  noticeId: string,
  outgoing: Outgoing,
  sent: SendResult,
): Promise<void> {
  const notice = await one<{ sent_at: Date | null; dropped_at: Date | null }>(
    ctx.tx,
    sql`SELECT sent_at, dropped_at FROM notifications WHERE id = ${noticeId} FOR UPDATE`,
  );
  if (!notice || notice.sent_at || notice.dropped_at) return;
  if ("refused" in sent) {
    await ctx.tx.execute(
      sql`UPDATE notifications SET dropped_at = ${ctx.now}, drop_reason = 'undeliverable', sealed_message = NULL WHERE id = ${noticeId}`,
    );
    await enqueueFailure(ctx.tx, scopeOf(ctx), {
      notification_id: noticeId,
      failure: sent.refused,
      permanent: sent.permanent,
      said: sent.said,
      at: ctx.now.toISOString(),
    });
    return;
  }
  await ctx.tx.execute(
    sql`UPDATE notifications SET sent_at = ${ctx.now}, provider_message_id = ${sent.providerMessageId}, sealed_message = NULL WHERE id = ${noticeId}`,
  );
  if (outgoing.link) {
    await enqueueOpenedCheck(ctx.tx, scopeOf(ctx), outgoing.link);
    await enqueueRenewal(ctx.tx, scopeOf(ctx), outgoing.link);
  }
}
