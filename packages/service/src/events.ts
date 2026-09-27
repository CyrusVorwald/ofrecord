import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import { settingNames } from "@ofrecord/db/session";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { systemActorOf } from "./permissions.ts";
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
  /**
   * The Project the event belongs to, or null for an Organization-level subject; required so no
   * emitter leaves it out. An event naming a Case carries that Case's Project (the database checks).
   */
  projectId: string | null;
  caseId?: string;
  payload: Record<string, unknown>;
}

export const EVENTS_CHANNEL = "ofrecord_events";

/** What `pg_notify` carries on commit; the stream wakes the Organization it names. */
export const EventNotification = z.object({
  organization_id: z.string(),
  last_sequence: z.number().int(),
});
export type EventNotification = z.infer<typeof EventNotification>;

/**
 * Writes events and announces the last on commit. Each takes its `sequence` from the table's
 * identity while this transaction holds the Organization's events lock, which it keeps until commit,
 * so within an Organization sequences rise in commit order and a stream that has read sequence N
 * has read every committed event below it. Ids stay UUIDv7 and play no part in the order.
 */
export async function emitEvents(
  tx: Tx,
  scope: Scope,
  events: readonly OutboundEvent[],
): Promise<string[]> {
  if (events.length === 0) return [];
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`events:${scope.organizationId}`}))`,
  );
  const ids: string[] = [];
  let lastSequence = 0;
  for (const e of events) {
    const id = uuidv7();
    ids.push(id);
    const [written] = await rows<{ sequence: string }>(
      tx,
      sql`INSERT INTO events (id, organization_id, project_id, type, subject_id, case_id, payload, occurred_at, created_by_actor_id)
          VALUES (${id}, ${scope.organizationId}, ${e.projectId}, ${e.type}, ${e.subjectId}, ${e.caseId ?? null}, ${jsonb(e.payload)}, ${scope.now}, ${scope.actorId})
          RETURNING sequence`,
    );
    lastSequence = Number(written?.sequence);
  }
  const notification: EventNotification = {
    organization_id: scope.organizationId,
    last_sequence: lastSequence,
  };
  await tx.execute(sql`SELECT pg_notify(${EVENTS_CHANNEL}, ${JSON.stringify(notification)})`);
  return ids;
}

/** One row of the outbox as the stream carries it (docs/api-surface.md, REST conventions). */
export interface StoredEvent {
  id: string;
  /** The stream's cursor; never sent. */
  sequence: number;
  type: string;
  subject_id: string;
  /** The Project the event belongs to; null for an Organization-level subject. */
  project_id: string | null;
  case_id: string | null;
  occurred_at: Date;
  payload: Record<string, unknown>;
}

/** The newest event of an Organization: one read of its `(organization_id, sequence)` index. */
export const newestEventQuery = (organizationId: string) =>
  sql`SELECT sequence FROM events WHERE organization_id = ${organizationId} ORDER BY sequence DESC LIMIT 1`;

/**
 * The newest event sequence of the session's Organization, whichever Project it belongs to: a
 * number and nothing else, so it reveals no row the caller cannot read. The stream starts from it,
 * and advances past events the caller cannot see with it. Row-level security shows each Member
 * only their Projects' events, so the read binds the Organization's System Actor, which sees every
 * Project, in the one transaction.
 */
export async function newestEventSequence(db: Db, session: BoundSession): Promise<number | null> {
  const { organizationId } = session;
  return withSession(db, { organizationId }, async (tx) => {
    const system = await systemActorOf(tx, organizationId);
    if (!system) return null;
    await tx.execute(sql`SELECT set_config(${settingNames.actorId}, ${system.id}, true)`);
    const found = await one<{ sequence: string }>(tx, newestEventQuery(organizationId));
    return found ? Number(found.sequence) : null;
  });
}

/**
 * The events after sequence `after` the session can see, oldest first, at most `limit`. Read as
 * the session's Actor, never as the worker, so row-level security scopes them by Project as it
 * scopes their rows.
 */
export async function eventsAfter(
  db: Db,
  session: BoundSession,
  after: number | null,
  limit = 500,
): Promise<StoredEvent[]> {
  const found = await withSession(db, session, (tx) =>
    rows<Omit<StoredEvent, "sequence"> & { sequence: string }>(
      tx,
      sql`SELECT id, sequence, type, subject_id, project_id, case_id, occurred_at, payload FROM events
           WHERE organization_id = ${session.organizationId} AND sequence > ${after ?? 0}
           ORDER BY sequence LIMIT ${limit}`,
    ),
  );
  return found.map((e) => ({ ...e, sequence: Number(e.sequence) }));
}
