# ADR 0012: The events table is the replication log

**Status:** Accepted; its line on a snooze's event is superseded by ADR 0015, under which the inbox's events are read by their recipient alone. Supersedes the read-path line of ADR 0003 ("Read-path sync is a per-tenant cursor over the case history and attribute-value history. The `events` outbox exists for notification delivery and is not a truth store.").

## Context

The web app is moving to a client store that holds rows and keeps them current, the way Linear's client does. A store like that needs three things from the server: one ordered feed of changes, a cursor into it that every response can name, and a way to read the rows a change touched.

ADR 0003 placed the read path on two cursors, one over `case_history` and one over the attribute-value history. Neither covers comments, Views, Documents, Records being created, Assignments, or a case retitled by its Record, and two feeds have no common order. The `events` table already has everything the read path needs. It is written in the transaction of each change. Its `sequence` rises in commit order within an Organization (DECISIONS.md, the event stream reads in commit order). Row-level security scopes it by Project. Every command and most soft writes emit to it. The leaders build on one ordered log:

- Linear's sync engine streams one log of changes with a `lastSyncId`. Every mutation answers the id its change took, and a client applies the deltas after its own id.
- Replicache and Zero keep a cookie or cursor per client, and the server answers the changes after it.

## Decision

`events` is the replication log, ordered, filtered by row-level security, and naming the rows each change touched. The history tables stay the record (ADR 0001 stands): an event is how a client learns what to read again, never what a row holds.

- **Cursor.** `events.sequence`, global and monotonic, so an Organization's sequences have gaps. Every response's `meta.sync_id` is one, as a decimal string: for a write, the last event it wrote; for a write that wrote none, or a read, the Organization's newest. An idempotent answer is stored after the events, in their transaction, so a replay answers the first `sync_id`. The SSE id of every message, heartbeats included, is the cursor, and a stream resumes from `Last-Event-ID` or `?after=` within 5,000 events and a day. Past that it sends `reset`, and the client reads everything again.
- **Payload rule.** An event names rows by its subject and case, and by `assignment_ids` where its subject is a Requirement's row. It never needs to carry their content. `get-sync-delta` answers the events after a cursor with the current rows they name, read as the caller in one transaction, in the shapes the list and detail reads already answer.
- **Coverage.** Every registry write and every job kind either emits an event in its tests or is listed with a reason in `registry-coverage.test.ts`. Writes that changed rows silently now emit `record.created`, `document.*`, `case.updated` (a title, or a projection repair), and `view.*`. Work that commits later, such as a Record change's re-evaluation of its open cases, arrives as later events with later sequences.
- **Tombstones.** A named row the caller can no longer read, or that is gone (a deleted View), is answered as `{ model, id }` with no content. Losing a Role emits only an Organization-level `role_grant.changed` or `member.changed`, which names no row. On those, and on `project.changed`, a client checks again every row it holds in the scope, and drops each one the reads no longer answer. A delegation changes whom a decision is for, not who may read what (its delegate already reads every case of the Project), so `delegation.changed` reads again only the lists it changes.
- **RLS parity.** The feed is an access-control surface (ADR 0003, ADR 0008). An event is read as its subject is read: a Case's as the Case, and a Document's, Record's, or Comment's only where that row is. A View's event is read by its owner, and by the Project while the View is or was shared, which its payload says, since a deleted View leaves no row to check. A snooze's event (`assignment.snoozed`) is read only by the Member whose snooze it is, whom its payload names, as the snooze row is read; a reader of the Case does not learn whose row was snoozed. The event's writer and the Organization's System Actor read every event. The delta reads its rows as the caller under row-level security and the same `project.read` filters as the reads it mirrors. Tests prove that a caller without access gets a tombstone or nothing, never content.

The two write classes, principle 4, and the offline rules of ADR 0003 are unchanged: a command still renders only from confirmed server state, and the cursor only tells a client when the confirmed state has reached it.

## Alternatives considered

- **Cursors over the history tables (ADR 0003's line)**, rejected. There would be two feeds with no common order, and neither covers comments, Views, Documents, Assignments, or projections.
- **Logical replication (ElectricSQL, a WAL-reading proxy)**, rejected for now. Row-level security does not apply to replication slots, so parity would be a second implementation of every policy. It also adds a process ADR 0004 does not need.
- **Full row content in every payload**, rejected. A payload is written once, for every reader, so it cannot be shaped per reader under row-level security. It would also duplicate the history.

## Consequences

- Every new write must emit, or be listed as exempt with its reason, and the coverage test fails until it is.
- The events policy is a parity obligation: a new kind of subject with a reader rule of its own adds a branch to it, with its test.
- The writer's events lock is held for a few inserts per transaction; its cost is measured with the slice and revisited if a single Organization's write rate makes it the bottleneck.
- `events` is still never consulted for audit; the history and audit tables answer that.
