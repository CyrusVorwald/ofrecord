import type { EventMessage, EventType, SyncModel, SyncRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/sync";
import { sql } from "drizzle-orm";
import { assignmentsByIds, casesByIds } from "../cases/reads.ts";
import { commentsNow } from "../comments/reads.ts";
import { documentsByIds } from "../documents/operations.ts";
import { newestSequenceIn, readEventsAfter } from "../events.ts";
import { inboxRowsByKeys } from "../inbox/read.ts";
import { recordsByIds } from "../records/index.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { viewsByIds } from "../views/index.ts";

/**
 * The delta (ADR 0011; docs/api-surface.md, Sync): the change feed after a sync id as the caller
 * reads it, and the rows its events name as they stand now, read as the caller in the one
 * transaction, so row-level security decides both. Events name rows and carry no content; a named
 * row the caller cannot read, or that is gone, answers a tombstone and never its content.
 */

type Event = Extract<EventMessage, { sync_id: string }>;
type Named = [SyncModel, string];
/** The part of an event's type before its dot: what kind of row it is about. */
type PrefixOf<T> = T extends `${infer P}.${string}` ? P : never;
type EventPrefix = PrefixOf<EventType>;

const ids = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

/** The Case an event is about, whose list row changes with it. */
const ofCase = (e: Event): Named[] => (e.case_id ? [["case", e.case_id]] : []);

/**
 * The rows each kind of event names. A case's own events, its Evidence's and Checks', and a
 * comment's name the case, whose list row summarizes them; an Assignment's names its rows, by its
 * subject or, for a reassignment or an overdue deadline, whose subject is the Requirement, by
 * `assignment_ids`. A kind that names no row a delta answers is null: a client reads it again
 * whole. Every kind of the feed is listed, so a new one does not compile until someone decides.
 */
const naming = {
  case: ofCase,
  evidence: ofCase,
  check_run: ofCase,
  document_version: (e) => [
    ...ofCase(e),
    ...(typeof e.payload.document_id === "string"
      ? [["document", e.payload.document_id] as Named]
      : []),
  ],
  assignment: (e) => {
    const named = ids(e.payload.assignment_ids);
    return [
      ...(named.length ? named : [e.subject_id]).map((id): Named => ["assignment", id]),
      ...ofCase(e),
    ];
  },
  comment: (e) => [["comment", e.subject_id], ...ofCase(e)],
  record: (e) => [["record", e.subject_id]],
  document: (e) => [["document", e.subject_id]],
  view: (e) => [["view", e.subject_id]],
  // An inbox event names the reader's group (ADR 0012), which only its recipient reads.
  notification: (e) =>
    typeof e.payload.group_key === "string" ? [["inbox", e.payload.group_key]] : [],
  // A case's group names the case's row too, whose unread count My work's rows show (review S5).
  inbox_state: (e) =>
    ids(e.payload.group_keys).flatMap((key): Named[] =>
      key.startsWith("case:")
        ? [
            ["inbox", key],
            ["case", key.slice(5)],
          ]
        : [["inbox", key]],
    ),
  // Definitions, administration and the audit package are read again whole.
  definition: null,
  member: null,
  role_grant: null,
  role: null,
  delegation: null,
  project: null,
  organization: null,
  installation: null,
  webhook: null,
  audit_package: null,
  // A notice's delivery is read on the case's page, not in a list row.
  notice: null,
  // A Draft is read by its owner, a page and a meeting on their own pages, a link on the Context tab.
  draft: null,
  page: null,
  meeting: null,
  transcript: null,
  context: null,
  // A person's own preferences are read with their session, which no synced row holds.
  preferences: null,
  // A background job's end: a brief, an export and an import are read on their own pages, never
  // as a synced row (quality web-5b, A-5).
  brief: null,
  export: null,
  import: null,
} satisfies Record<EventPrefix, ((e: Event) => Named[]) | null>;

/** Every row the events name, each once, by model. */
function namedRows(events: readonly Event[]): Map<SyncModel, Set<string>> {
  const out = new Map<SyncModel, Set<string>>();
  for (const e of events) {
    const prefix = e.type.slice(0, e.type.indexOf(".")) as EventPrefix;
    for (const [model, id] of naming[prefix]?.(e) ?? []) {
      out.set(model, (out.get(model) ?? new Set()).add(id));
    }
  }
  return out;
}

const readable = (ctx: OperationContext) =>
  sql`(project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})`;

/** Each model's rows by id, read as the caller in the shape its own read answers. */
const readers: Record<
  SyncModel,
  (ctx: OperationContext, ids: string[]) => Promise<{ id: string }[]>
> = {
  case: casesByIds,
  assignment: assignmentsByIds,
  comment: (ctx, list) => commentsNow(ctx.tx, list, readable(ctx)),
  record: (ctx, list) => recordsByIds(ctx, list),
  document: documentsByIds,
  view: viewsByIds,
  inbox: inboxRowsByKeys,
};

/** The named rows the caller reads now, and a tombstone for each one they do not. */
async function rowsNamed(ctx: OperationContext, named: Map<SyncModel, Set<string>>) {
  const rows: SyncRow[] = [];
  const tombstones: { model: SyncModel; id: string }[] = [];
  for (const [model, wanted] of named) {
    const found = await readers[model](ctx, [...wanted]);
    const seen = new Set<string>();
    for (const data of found) {
      seen.add(data.id);
      rows.push({ model, id: data.id, data } as SyncRow);
    }
    for (const id of wanted) if (!seen.has(id)) tombstones.push({ model, id });
  }
  return { rows, tombstones };
}

const getSyncDelta = implement(contracts.getSyncDelta, {
  scope: "handler",
  async handler(ctx, input) {
    const after = Number(input.after);
    // Read first: every event at or below the Organization's newest has committed, so once the
    // page below holds every visible event after `after`, the caller has read up to it.
    const newest = await newestSequenceIn(ctx.tx, ctx.session.organizationId);
    // Ahead of the feed, as after the database was reset: the client did nothing wrong, so the
    // answer is the stream's own `reset`, not a refusal, and it reads everything again.
    if (after > newest)
      return {
        events: [],
        rows: [],
        tombstones: [],
        sync_id: String(newest),
        has_more: false,
        reset: true as const,
      };
    const found = await readEventsAfter(ctx.tx, ctx.session.organizationId, after, input.limit + 1);
    const page = found.slice(0, input.limit);
    const hasMore = found.length > input.limit;
    const last = page.at(-1)?.sequence ?? after;
    const events = page.map((e) => e.message);
    return {
      events,
      ...(await rowsNamed(ctx, namedRows(events))),
      sync_id: String(hasMore ? last : Math.max(newest, last)),
      has_more: hasMore,
    };
  },
});

export const syncOperations = [getSyncDelta];
