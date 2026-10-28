/**
 * Stored responses for writes that carry an `Idempotency-Key` (docs/api-surface.md; the model is
 * Stripe's): a row is written in flight in its own transaction before the effect and completed with
 * the status and body in the effect's transaction, so a retry replays the first answer whatever it
 * was, and a row still in flight means no effect committed.
 *
 * Two operations break that last premise: `ask-assistant` and `draft-case-brief` work their turn
 * in `prepare`, where each write the turn makes commits in its own registry call before the answer
 * is stored. So a turn ends within its budget, under `IN_FLIGHT_TAKEOVER_MS`, and is never taken
 * over while it runs; a turn that acted or drafted is stored and answered 200 however it ended, so a
 * retry replays it; and only a process that dies mid-turn, or a store that fails after the turn
 * acted, leaves writes no stored turn explains, which waits for a turn stored as it runs (quality
 * F-1, BASELINE-TODO).
 */
import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import { canonical } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { inFlight, ServiceError } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { type BoundSession, one, rows, type Tx, withSession } from "../session/index.ts";
import { jsonb } from "../sql.ts";

/** How long a stored answer is kept for a retry. */
const KEY_TTL_MS = 24 * 60 * 60 * 1000;
/** How long a claim stays in flight before a retry may take it over. */
export const IN_FLIGHT_TAKEOVER_MS = 5 * 60 * 1000;

/**
 * What a request whose answer is never kept stores (`storedAnswer`): its key, its request's hash,
 * and that it ran, so a replay with the same key runs it again rather than answering a copy, and a
 * different body under the key is still refused.
 */
export const RUN_AGAIN = { idempotency: "run-again" } as const;
const runsAgain = (response: unknown) =>
  typeof response === "object" &&
  response !== null &&
  (response as Record<string, unknown>).idempotency === RUN_AGAIN.idempotency;

/** A stored answer: a success carries the sync id its meta answered (ADR 0011), a refusal none. */
type Stored = { status: number; body: unknown; syncId?: number | null };

export const requestHash = (operation: string, input: unknown): string =>
  sha256Hex(canonical([operation, input]));

type Row = {
  id: string;
  state: "in_flight" | "completed";
  request_hash: string;
  status: number | null;
  response: unknown;
  sync_id: string | null;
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
): Promise<Stored | string | typeof RUN_AGAIN> {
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
      sql`SELECT id, state, request_hash, status, response, sync_id, started_at FROM idempotency_keys
           WHERE organization_id = ${session.organizationId} AND actor_id = ${session.actorId} AND key = ${input.key}`,
    );
    if (!existing) throw inFlight();
    if (existing.request_hash !== input.hash) {
      throw new ServiceError(
        "idempotency_mismatch",
        "This idempotency key was already used with a different request.",
      );
    }
    // An answer never kept: the request runs again under the same key.
    if (existing.state === "completed") return answered(existing);
    const age = input.now.getTime() - existing.started_at.getTime();
    if (age < IN_FLIGHT_TAKEOVER_MS) throw inFlight();
    // Abandoned by an interrupted request, whose effect never committed: this retry takes it over.
    await tx.execute(
      sql`DELETE FROM idempotency_keys WHERE id = ${existing.id} AND state = 'in_flight'`,
    );
    const [retaken] = await insert();
    if (!retaken) throw inFlight();
    return retaken.id;
  });
}

/**
 * A completed key's stored answer; an answer never kept is `RUN_AGAIN`, so the request runs again,
 * its key spent, storing nothing more.
 */
function answered(existing: Row): Stored | typeof RUN_AGAIN {
  if (runsAgain(existing.response)) return RUN_AGAIN;
  return {
    status: existing.status as number,
    body: existing.response,
    syncId: existing.sync_id === null ? null : Number(existing.sync_id),
  };
}

/** Stores the answer under the claim. False when the claim is gone: a retry took it over. */
export async function completeKey(tx: Tx, claim: string, stored: Stored): Promise<boolean> {
  const updated = await tx.execute(
    sql`UPDATE idempotency_keys SET state = 'completed', status = ${stored.status}, response = ${jsonb(stored.body)}, sync_id = ${stored.syncId ?? null}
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
