import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Scope } from "./scope.ts";
import { type BoundSession, one, rows, type Tx, withSession } from "./session/index.ts";
import { jsonb } from "./sql.ts";

/**
 * The delivery outbox (docs/api-surface.md, Events): rows written in the same transaction as the
 * change, payloads in public API shapes, and a notification on commit for the stream to wake on.
 */
export const eventTypes = [
  "case.command_applied",
  "case.requirement_changed",
  "case.stage_changed",
  "case.milestone_reached",
  "case.milestone_lost",
  "case.ended",
  "assignment.created",
  "assignment.reassigned",
  "assignment.closed",
  "assignment.overdue",
  "document_version.ready",
  "document_version.failed",
  "document_version.stale",
  "evidence.added",
  "record.updated",
  "comment.created",
  "process_version.saved",
  "audit_package.generated",
] as const;
export type EventType = (typeof eventTypes)[number];

const known = new Set<string>(eventTypes);

/** An event type named elsewhere, such as by the engine's derived events, checked against the list. */
export function eventType(type: string): EventType {
  if (!known.has(type)) throw new Error(`${type} is not a known event type.`);
  return type as EventType;
}

export interface OutboundEvent {
  type: EventType;
  subjectId: string;
  caseId?: string;
  payload: Record<string, unknown>;
}

export const EVENTS_CHANNEL = "ofrecord_events";

/** What `pg_notify` carries on commit; the stream wakes the Organization it names. */
export const EventNotification = z.object({ organization_id: z.string(), last_id: z.string() });
export type EventNotification = z.infer<typeof EventNotification>;

export async function emitEvents(
  tx: Tx,
  scope: Scope,
  events: readonly OutboundEvent[],
): Promise<string[]> {
  if (events.length === 0) return [];
  // Ids are minted in commit order per Organization: emitters of one Organization take a
  // transaction lock before minting, so a stream that has read id N has read everything below it.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`events:${scope.organizationId}`}))`,
  );
  const ids: string[] = [];
  for (const e of events) {
    const id = uuidv7();
    ids.push(id);
    await tx.execute(
      sql`INSERT INTO events (id, organization_id, type, subject_id, case_id, payload, occurred_at, created_by_actor_id)
          VALUES (${id}, ${scope.organizationId}, ${e.type}, ${e.subjectId}, ${e.caseId ?? null}, ${jsonb(e.payload)}, ${scope.now}, ${scope.actorId})`,
    );
  }
  const notification: EventNotification = {
    organization_id: scope.organizationId,
    last_id: ids[ids.length - 1] as string,
  };
  await tx.execute(sql`SELECT pg_notify(${EVENTS_CHANNEL}, ${JSON.stringify(notification)})`);
  return ids;
}

/** One row of the outbox as the stream carries it (docs/api-surface.md, REST conventions). */
export interface StoredEvent {
  id: string;
  type: string;
  subject_id: string;
  case_id: string | null;
  occurred_at: Date;
  payload: Record<string, unknown>;
}

/** The newest event id the session can see, so a stream starts from now. */
export async function newestEventId(db: Db, session: BoundSession): Promise<string | null> {
  return withSession(db, session, async (tx) => {
    const found = await one<{ id: string }>(
      tx,
      sql`SELECT id::text AS id FROM events ORDER BY id DESC LIMIT 1`,
    );
    return found?.id ?? null;
  });
}

/** The events after `after` the session can see, oldest first, at most `limit`. */
export async function eventsAfter(
  db: Db,
  session: BoundSession,
  after: string | null,
  limit = 500,
): Promise<StoredEvent[]> {
  return withSession(db, session, (tx) =>
    rows<StoredEvent>(
      tx,
      sql`SELECT id, type, subject_id, case_id, occurred_at, payload FROM events
           WHERE (${after}::uuid IS NULL OR id > ${after}::uuid) ORDER BY id LIMIT ${limit}`,
    ),
  );
}
