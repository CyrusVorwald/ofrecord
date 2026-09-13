import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import type { Tx } from "./session/index.ts";
import { jsonb } from "./sql.ts";

/**
 * The delivery outbox (docs/api-surface.md, Events): rows written in the same transaction as the
 * change, payloads in public API shapes, and a notification on commit for the stream to wake on.
 */
export interface OutboundEvent {
  type: string;
  subjectId: string;
  caseId?: string;
  payload: Record<string, unknown>;
}

export const EVENTS_CHANNEL = "ofrecord_events";

export async function emitEvents(
  tx: Tx,
  scope: { organizationId: string; actorId: string; now: Date },
  events: OutboundEvent[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const e of events) {
    const id = uuidv7();
    ids.push(id);
    await tx.execute(
      sql`INSERT INTO events (id, organization_id, type, subject_id, case_id, payload, occurred_at, created_by_actor_id)
          VALUES (${id}, ${scope.organizationId}, ${e.type}, ${e.subjectId}, ${e.caseId ?? null}, ${jsonb(e.payload)}, ${scope.now}, ${scope.actorId})`,
    );
  }
  if (ids.length) {
    await tx.execute(
      sql`SELECT pg_notify(${EVENTS_CHANNEL}, ${JSON.stringify({ organization_id: scope.organizationId, last_id: ids[ids.length - 1] })})`,
    );
  }
  return ids;
}
