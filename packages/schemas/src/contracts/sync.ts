import { z } from "zod";
import { eventTypes } from "../events.ts";
import { answeredInstant } from "../inputs.ts";
import { limitUpTo } from "../pagination.ts";
import { contract } from "../registry.ts";
import { ViewRow } from "../views.ts";
import { AssignmentListItem } from "./assignments.ts";
import { CaseListItem } from "./cases.ts";
import { CommentRow } from "./collaboration.ts";
import { RecordRow } from "./data.ts";
import { DocumentRow } from "./documents.ts";
import { InboxRow } from "./inbox.ts";

/**
 * A position in the Organization's change feed (ADR 0011): the decimal `sequence` of an `events`
 * row. Every response's `meta.sync_id` is one, and so is each event's.
 */
const syncId = z
  .string()
  .regex(/^\d{1,18}$/, "A sync id is a whole number.")
  .meta({ id: "SyncId" });

/** One row of the change feed as the stream and the delta send it. */
const SyncEvent = z
  .object({
    id: z.string(),
    sync_id: syncId,
    type: z.enum(eventTypes),
    subject_id: z.string(),
    project_id: z.string().nullable(),
    case_id: z.string().nullable(),
    occurred_at: answeredInstant,
    payload: z.record(z.string(), z.unknown()),
  })
  .meta({ id: "SyncEvent" });

/** The models a delta answers rows of, each in the shape its own read answers. */
const syncModels = [
  "case",
  "assignment",
  "comment",
  "record",
  "document",
  "view",
  "inbox",
] as const;
export type SyncModel = (typeof syncModels)[number];

const rowOf = <M extends SyncModel, T extends z.ZodType>(model: M, data: T) =>
  z.object({ model: z.literal(model), id: z.string(), data });

/**
 * A row an event names, as it stands now for the caller: a case as `list-cases` answers it, an
 * assignment as `list-assignments` answers it with `mine`, a comment as `list-comments`, a record
 * as `get-records-by-ids`, a document as `get-document` answers its row, a view as `get-view`, and
 * an inbox group as `list-inbox` answers it, by its group key, Done or not (ADR 0012).
 */
export const SyncRow = z
  .discriminatedUnion("model", [
    rowOf("case", CaseListItem),
    rowOf("assignment", AssignmentListItem),
    rowOf("comment", CommentRow),
    rowOf("record", RecordRow),
    rowOf("document", DocumentRow),
    rowOf("view", ViewRow),
    rowOf("inbox", InboxRow),
  ])
  .meta({ id: "SyncRow" });
export type SyncRow = z.infer<typeof SyncRow>;

/** A row an event names that is gone, or that the caller may no longer read. */
const SyncTombstone = z
  .object({ model: z.enum(syncModels), id: z.string() })
  .meta({ id: "SyncTombstone" });

export const getSyncDelta = contract({
  name: "get-sync-delta",
  group: "sync",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/sync/delta",
  input: z.strictObject({ after: syncId, limit: limitUpTo(500, 200) }),
  output: z.object({
    events: z.array(SyncEvent),
    rows: z.array(SyncRow),
    tombstones: z.array(SyncTombstone),
    /** Where the delta read up to: ask again from it. */
    sync_id: syncId,
    /** Whether more events wait past `sync_id`. */
    has_more: z.boolean(),
    /**
     * The sync id asked from is ahead of the feed, as after the database was reset: the answer holds
     * nothing, `sync_id` is the newest, and the client reads everything again, as the event stream's
     * `reset` says (ADR 0011).
     */
    reset: z.literal(true).optional(),
  }),
  permissions: [],
  description:
    "What changed since a sync id: the events the caller can read after it, oldest first, at most `limit`; each row they name as it stands now, read as the caller; a tombstone for each named row that is gone or the caller can no longer read; the sync id to ask from next; and whether more wait. A sync id ahead of the feed answers `reset: true` with nothing and the newest sync id, and the caller reads everything again.",
});

export const syncContracts = [getSyncDelta];
