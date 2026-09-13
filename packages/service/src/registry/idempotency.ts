import { createHash } from "node:crypto";
import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { ServiceError } from "../errors.ts";
import { type BoundSession, one, rows, withSession } from "../session/index.ts";
import { jsonb } from "../sql.ts";

/**
 * Stored responses for writes that carry an `Idempotency-Key` (docs/api-surface.md; the model is
 * Stripe's): a row is written in flight before the effect and completed with the status and body
 * after it, in their own transactions, so a retry replays the first answer whatever it was.
 */
export const KEY_TTL_MS = 24 * 60 * 60 * 1000;
export const IN_FLIGHT_TAKEOVER_MS = 5 * 60 * 1000;

export type Stored = { status: number; body: unknown };

export const requestHash = (operation: string, input: unknown): string =>
  createHash("sha256")
    .update(JSON.stringify([operation, canonical(input)]))
    .digest("hex");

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
 * different body or a request still in flight, and returns null when this request may proceed.
 * Concurrent first requests race on the unique index: exactly one inserts; the rest see its row.
 */
export async function claimKey(
  db: Db,
  session: BoundSession,
  input: { key: string; operation: string; hash: string; now: Date; command: boolean },
): Promise<Stored | null> {
  return withSession(db, session, async (tx) => {
    const insert = () =>
      rows<{ id: string }>(
        tx,
        sql`INSERT INTO idempotency_keys (id, organization_id, actor_id, key, operation, request_hash, started_at, expires_at, created_by_actor_id)
            VALUES (${uuidv7()}, ${session.organizationId}, ${session.actorId}, ${input.key}, ${input.operation}, ${input.hash},
                    ${input.now}, ${new Date(input.now.getTime() + KEY_TTL_MS)}, ${session.actorId})
            ON CONFLICT (organization_id, actor_id, key) DO NOTHING RETURNING id`,
      );
    if ((await insert()).length) return null;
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
    // Abandoned by an interrupted request. A command whose history row exists was applied and
    // must not run twice; anything else is taken over by this retry.
    if (input.command) {
      const applied = await one<{ id: string }>(
        tx,
        sql`SELECT id FROM case_history WHERE actor_id = ${session.actorId} AND idempotency_key = ${input.key} LIMIT 1`,
      );
      if (applied) {
        throw new ServiceError(
          "in_flight",
          "This request was applied but its answer was lost. Read the case for its current state.",
        );
      }
    }
    await tx.execute(sql`DELETE FROM idempotency_keys WHERE id = ${existing.id}`);
    if ((await insert()).length === 0)
      throw new ServiceError("in_flight", "This request is still being processed.");
    return null;
  });
}

export async function completeKey(
  db: Db,
  session: BoundSession,
  key: string,
  stored: Stored,
): Promise<void> {
  await withSession(db, session, async (tx) => {
    await tx.execute(
      sql`UPDATE idempotency_keys SET state = 'completed', status = ${stored.status}, response = ${jsonb(stored.body)}
           WHERE actor_id = ${session.actorId} AND key = ${key} AND state = 'in_flight'`,
    );
  });
}

/** An unexpected failure stores nothing; the row is released so a retry runs the request again. */
export async function releaseKey(db: Db, session: BoundSession, key: string): Promise<void> {
  await withSession(db, session, async (tx) => {
    await tx.execute(
      sql`DELETE FROM idempotency_keys WHERE actor_id = ${session.actorId} AND key = ${key} AND state = 'in_flight'`,
    );
  });
}
