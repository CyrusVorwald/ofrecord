import type { Db } from "@ofrecord/db";
import type { EventType } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { asActor, systemActorOf } from "./permissions.ts";
import type { OperationContext } from "./registry/definition.ts";
import { type BoundSession, one, rows, withSession } from "./session/index.ts";

/**
 * The delivery outbox (docs/api-surface.md, Events): rows written in the same transaction as the
 * change, payloads in public API shapes, and a notification on commit for the stream to wake on. A
 * handler queues them with `ctx.emit`, and the transaction writes them last (registry/context.ts).
 */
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
  /** Its `occurred_at` when the change records an instant of its own, such as a command's entry. */
  at?: Date;
}

/**
 * A definition's change, one event for every kind (docs/api-surface.md, Events): its subject is the
 * definition, and a saved version gives its number.
 */
export const definitionChanged = (
  ctx: Pick<OperationContext, "emit">,
  kind: "process" | "form" | "policy" | "object" | "attribute",
  id: string,
  projectId: string | null,
  versionNumber?: number,
): void =>
  ctx.emit([
    {
      type: "definition.changed",
      subjectId: id,
      projectId,
      payload: versionNumber === undefined ? { kind } : { kind, version_number: versionNumber },
    },
  ]);

export const EVENTS_CHANNEL = "ofrecord_events";

/** What `pg_notify` carries on commit; the stream wakes the Organization it names. */
export const EventNotification = z.object({
  organization_id: z.string(),
  last_sequence: z.number().int(),
});
export type EventNotification = z.infer<typeof EventNotification>;

/** One row of the outbox as the stream carries it (docs/api-surface.md, REST conventions). */
export interface StoredEvent {
  id: string;
  /** The stream's cursor; never sent. */
  sequence: number;
  /** One of `eventTypes`, the only types the service writes. */
  type: EventType;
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
    const found = await asActor(tx, system.id, (inner) =>
      one<{ sequence: string }>(inner, newestEventQuery(organizationId)),
    );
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
