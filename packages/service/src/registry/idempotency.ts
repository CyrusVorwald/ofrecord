import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { ServiceError } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { type BoundSession, one, rows, type Tx, withSession } from "../session/index.ts";
import { jsonb } from "../sql.ts";

/**
 * Stored responses for writes that carry an `Idempotency-Key` (docs/api-surface.md; the model is
 * Stripe's): a row is written in flight in its own transaction before the effect and completed with
 * the status and body in the effect's transaction, so a retry replays the first answer whatever it
 * was, and a row still in flight means no effect committed.
 */
export const KEY_TTL_MS = 24 * 60 * 60 * 1000;
export const IN_FLIGHT_TAKEOVER_MS = 5 * 60 * 1000;

export type Stored = { status: number; body: unknown };

export const requestHash = (operation: string, input: unknown): string =>
  sha256Hex(JSON.stringify([operation, canonical(input)]));

function canonical(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

type Row = {
  id: string;
  state: "in_flight" | "completed";
  request_hash: string;
  status: number | null;
  response: unknown;
  started_at: Date;
};

/**
 * Claims the key. Returns the stored answer when this request was already answered, throws for a
 * different body or a request still in flight, and returns the claim's id when this request may
 * proceed. Concurrent first requests race on the unique index: exactly one inserts; the rest see
 * its row.
 */
export async function claimKey(
  db: Db,
  session: BoundSession,
  input: { key: string; operation: string; hash: string; now: Date },
): Promise<Stored | string> {
  return withSession(db, session, async (tx) => {
    const insert = () =>
      rows<{ id: string }>(
        tx,
        sql`INSERT INTO idempotency_keys (id, organization_id, actor_id, key, operation, request_hash, started_at, expires_at, created_by_actor_id)
            VALUES (${uuidv7()}, ${session.organizationId}, ${session.actorId}, ${input.key}, ${input.operation}, ${input.hash},
                    ${input.now}, ${new Date(input.now.getTime() + KEY_TTL_MS)}, ${session.actorId})
            ON CONFLICT (organization_id, actor_id, key) DO NOTHING RETURNING id`,
      );
    const [claimed] = await insert();
    if (claimed) return claimed.id;
    const existing = await one<Row>(
      tx,
      sql`SELECT id, state, request_hash, status, response, started_at FROM idempotency_keys
           WHERE actor_id = ${session.actorId} AND key = ${input.key}`,
    );
    if (!existing) throw new ServiceError("in_flight", "This request is still being processed.");
    if (existing.request_hash !== input.hash) {
      throw new ServiceError(
        "idempotency_mismatch",
        "This idempotency key was already used with a different request.",
      );
    }
    if (existing.state === "completed")
      return { status: existing.status as number, body: existing.response };
    const age = input.now.getTime() - new Date(existing.started_at).getTime();
    if (age < IN_FLIGHT_TAKEOVER_MS)
      throw new ServiceError("in_flight", "This request is still being processed.");
    // Abandoned by an interrupted request, whose effect never committed: this retry takes it over.
    await tx.execute(
      sql`DELETE FROM idempotency_keys WHERE id = ${existing.id} AND state = 'in_flight'`,
    );
    const [retaken] = await insert();
    if (!retaken) throw new ServiceError("in_flight", "This request is still being processed.");
    return retaken.id;
  });
}

/** Stores the answer under the claim. False when the claim is gone: a retry took it over. */
export async function completeKey(tx: Tx, claim: string, stored: Stored): Promise<boolean> {
  const updated = await tx.execute(
    sql`UPDATE idempotency_keys SET state = 'completed', status = ${stored.status}, response = ${jsonb(stored.body)}
         WHERE id = ${claim} AND state = 'in_flight'`,
  );
  return updated.rowCount === 1;
}

/** An unexpected failure stores nothing; the row is released so a retry runs the request again. */
export async function releaseKey(db: Db, session: BoundSession, claim: string): Promise<void> {
  await withSession(db, session, async (tx) => {
    await tx.execute(sql`DELETE FROM idempotency_keys WHERE id = ${claim} AND state = 'in_flight'`);
  });
}
