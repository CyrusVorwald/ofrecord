import type { Db } from "@ofrecord/db";
import type { EventMessage, EventType } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { asSystem, effectivePermissions } from "./permissions.ts";
import type { OperationContext } from "./registry/definition.ts";
import { type BoundSession, one, rows, type Tx, withSession } from "./session/index.ts";

/**
 * The Organization's change feed (ADR 0011; docs/api-surface.md, Events): rows written in the same
 * transaction as the change, payloads in public API shapes, and a notification on commit for the
 * stream to wake on. A handler queues them with `ctx.emit`, and the transaction writes them last
 * (registry/context.ts).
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
  /**
   * Written as the Organization's System Actor, for a change the caller caused to a row they may
   * not read, such as a case in another Project that a Record's change retitled.
   */
  system?: true;
}

/**
 * A person's own preferences changed, read by that person alone (docs/api-surface.md, Events), so
 * their other tabs and devices read their session again; no webhook hears it.
 */
export const preferencesChanged = (memberId: string, actorId: string): OutboundEvent => ({
  type: "preferences.changed",
  subjectId: memberId,
  projectId: null,
  payload: { actor_id: actorId },
});

/**
 * A background job ended (docs/api-surface.md, Events; quality web-5b, A-5), so a page that waits on
 * it reads it again, with no poll; each is read as its subject's own row is, and no webhook hears
 * it. A case brief's job for one person, completed or out of attempts, whatever it made: read by
 * that person alone, written by the worker once it has settled the job (`JobKind.ended`).
 */
export const briefChanged = (job: {
  project_id: string;
  case_id: string;
  meeting_id: string;
  actor_id: string;
}): OutboundEvent => ({
  type: "brief.changed",
  subjectId: job.case_id,
  projectId: job.project_id,
  caseId: job.case_id,
  payload: { actor_id: job.actor_id, meeting_id: job.meeting_id },
});

/**
 * An export was asked for (`queued`, or `building` for an Organization's), or its status moved to
 * an end; read by its requester and an auditor, as the export is, whose list of exports shows it
 * while it builds.
 */
export const exportChanged = (
  exportId: string,
  status: "queued" | "building" | "ready" | "failed" | "expired",
): OutboundEvent => ({
  type: "export.changed",
  subjectId: exportId,
  projectId: null,
  payload: { export_id: exportId, status },
});

/**
 * An import changed where its readers wait on it; `status` is the import's own now: `draft` when a
 * draft is started, discarded or restored, or an apply did not go through; `applied` or `undone`
 * when an apply or an Undo ended, or `applied` for an Undo set aside. Read by whoever reads the
 * import (`event_subject_ids('import')`, the db package's sql/session.sql), whose page, toast and
 * list of imports read it again on this, with no timer; whether a draft is discarded is the
 * import's to say (`discarded_at`).
 */
export const importChanged = (
  job: { id: string; project_id: string | null },
  status: "draft" | "applied" | "undone",
): OutboundEvent => ({
  type: "import.changed",
  subjectId: job.id,
  projectId: job.project_id,
  payload: { import_id: job.id, status },
});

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

/**
 * What `pg_notify` carries on commit: the stream wakes the Organization it names, or, for a
 * change to someone's unsent words (wave 4) or their display of a list (wave 6), tells that
 * person's own streams which place or list changed, with nothing else and nothing stored.
 */
const UnsentNotice = z.object({
  actor_id: z.string(),
  case_id: z.string().nullable(),
  record_id: z.string().nullable(),
  /** A Process's intake form (wave 7); absent from a notice of an earlier server. */
  process_id: z.string().nullable().optional(),
  /** A Form's or a Policy's draft of its next version (wave 7, AU-11), the same. */
  form_id: z.string().nullable().optional(),
  policy_id: z.string().nullable().optional(),
  /** An Object's New record (wave 7, OR-9), the same. */
  object_id: z.string().nullable().optional(),
  place: z.string(),
});
type UnsentNotice = z.infer<typeof UnsentNotice>;
/**
 * A reader's own display or last filter of a list changed (wave 6): told to that person's streams
 * alone, so their other open pages read their preferences again, as Linear syncs `ViewPreferences`.
 */
const PreferenceNotice = z.object({
  actor_id: z.string(),
  project_id: z.string(),
  view_key: z.string(),
});
type PreferenceNotice = z.infer<typeof PreferenceNotice>;
/**
 * Someone started, ended, or kept working on a draft of a definition's next version (wave 7,
 * AU-11): told to the streams of those who may save its versions, naming the definition and the
 * writer, never the words, and stored nowhere.
 */
const VersionDraftNotice = z.object({
  actor_id: z.string(),
  project_id: z.string().nullable(),
  kind: z.enum(["process", "form", "policy"]),
  definition_id: z.string(),
});
export type VersionDraftNotice = z.infer<typeof VersionDraftNotice>;
/** What only one person's own streams hear: their unsent words or their list preferences changed. */
export type OwnNotice = { unsent: UnsentNotice } | { view_preference: PreferenceNotice };
export const EventNotification = z.union([
  z.object({ organization_id: z.string(), last_sequence: z.int() }),
  z.object({ organization_id: z.string(), unsent: UnsentNotice }),
  z.object({ organization_id: z.string(), view_preference: PreferenceNotice }),
  z.object({ organization_id: z.string(), version_draft: VersionDraftNotice }),
]);
export type EventNotification = z.infer<typeof EventNotification>;

/**
 * One row of the feed: its `sequence`, the stream's cursor and never sent, and the message the
 * stream sends for it (docs/api-surface.md, REST conventions).
 */
export interface StoredEvent {
  sequence: number;
  message: Extract<EventMessage, { sync_id: string }>;
}

/** The newest event of an Organization: one read of its `(organization_id, sequence)` index. */
export const newestEventQuery = (organizationId: string) =>
  sql`SELECT sequence FROM events WHERE organization_id = ${organizationId} ORDER BY sequence DESC LIMIT 1`;

/**
 * The newest event sequence of the session's Organization, whichever Project it belongs to, 0
 * before the first: a number and nothing else, so it reveals no row the caller cannot read. The
 * stream starts from it, and advances past events the caller cannot see with it. Read as
 * `newestSequenceIn` reads it, as the Organization's System Actor.
 */
export const newestEventSequence = (db: Db, { organizationId }: BoundSession): Promise<number> =>
  withSession(db, { organizationId }, (tx) => newestSequenceIn(tx, organizationId));

/**
 * Where the session's Actor may save versions of definitions, as `list-version-drafts` requires:
 * whom a draft's notice is told (AU-11). One read of their permissions, answered as a test of a
 * Project, the Organization's for null, so a stream reads it when it opens and at each recheck,
 * never once per notice (runtime R3-1).
 */
export const definerOf = (db: Db, session: BoundSession) =>
  withSession(db, session, async (tx) => {
    const permissions = await effectivePermissions(tx, session.actorId);
    return (projectId: string | null): boolean => {
      try {
        permissions.requireOn(projectId, "definitions");
        return true;
      } catch {
        return false;
      }
    };
  });

/**
 * Whether a stream may resume after `after` (ADR 0011): the cursor is not ahead of the
 * Organization's feed, at most `events` events follow it, and the first of them is no older than
 * `since`. Counted as the System Actor, a number and nothing else, as `newestEventSequence` reads;
 * past the bound a client reads everything again, which costs less than the replay.
 */
export async function resumable(
  db: Db,
  session: BoundSession,
  input: { after: number; events: number; since: Date },
): Promise<boolean> {
  const { organizationId } = session;
  return withSession(db, { organizationId }, async (tx) => {
    const found = await asSystem(tx, { organizationId }, async (inner) => {
      const newest = await one<{ sequence: string }>(inner, newestEventQuery(organizationId));
      const following = await one<{ n: number; oldest: Date | null }>(
        inner,
        sql`SELECT count(*)::int AS n, min(occurred_at) AS oldest FROM (
              SELECT occurred_at FROM events WHERE organization_id = ${organizationId} AND sequence > ${input.after}
               ORDER BY sequence LIMIT ${input.events + 1}) e`,
      );
      return { newest: newest ? Number(newest.sequence) : 0, following };
    });
    const { n, oldest } = found.following ?? { n: 0, oldest: null };
    return (
      input.after <= found.newest &&
      n <= input.events &&
      (oldest === null || oldest.getTime() >= input.since.getTime())
    );
  });
}

/**
 * The newest event sequence of the Organization, read inside a transaction already open as anyone:
 * the sync id a response answers when its operation wrote no event (ADR 0011). Bound to the System
 * Actor for the one read, so it is the Organization's newest, not the caller's; 0 before the first.
 */
export async function newestSequenceIn(tx: Tx, organizationId: string): Promise<number> {
  const found = await asSystem(tx, { organizationId }, (inner) =>
    one<{ sequence: string }>(inner, newestEventQuery(organizationId)),
  );
  return found ? Number(found.sequence) : 0;
}

/** The columns of an event as the stream and the delta send it, its sequence beside them. */
const eventColumns = sql`id, sequence, type, subject_id, project_id, case_id, occurred_at, payload`;

type EventRow = Omit<StoredEvent["message"], "occurred_at" | "sync_id"> & {
  sequence: string;
  occurred_at: Date;
};

/** A stored event row as it is sent, with its sequence as `sync_id`. */
const storedEvent = ({ sequence, occurred_at, ...e }: EventRow): StoredEvent => ({
  sequence: Number(sequence),
  message: { ...e, sync_id: sequence, occurred_at: occurred_at.toISOString() },
});

/** The events after `after` the transaction's Actor can read, oldest first, at most `limit`. */
export const readEventsAfter = async (
  tx: Tx,
  organizationId: string,
  after: number | null,
  limit: number,
): Promise<StoredEvent[]> =>
  (
    await rows<EventRow>(
      tx,
      sql`SELECT ${eventColumns} FROM events
           WHERE organization_id = ${organizationId} AND sequence > ${after ?? 0}
           ORDER BY sequence LIMIT ${limit}`,
    )
  ).map(storedEvent);

/**
 * The events after sequence `after` the session can see, oldest first, at most `limit`. Read as
 * the session's Actor, never as the worker, so row-level security scopes them by Project as it
 * scopes their rows.
 */
export function eventsAfter(
  db: Db,
  session: BoundSession,
  after: number | null,
  limit = 500,
): Promise<StoredEvent[]> {
  return withSession(db, session, (tx) =>
    readEventsAfter(tx, session.organizationId, after, limit),
  );
}
