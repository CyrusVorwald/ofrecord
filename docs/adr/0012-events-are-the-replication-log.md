# ADR 0012: The change feed: the events table is the replication log

**Status:** Accepted 2026-10-10. Restructured 2026-10-13: absorbs ADR 0003's sync parity invariant, ADR 0018's rule that a Webhook delivers only what its owner can read, and ADR 0019's Webhook body and the API version of the delta's rows; the inbox's reader rule stays in [ADR 0016](0016-inbox-personal-notification-state.md).

## Context

The web app keeps a client store that holds rows and keeps them current, the way Linear's client does ([client architecture](../client-architecture.md), The client store). A store like that needs three things from the server: one ordered feed of changes, a cursor into it that every response can name, and a way to read the rows a change touched.

ADR 0003 first placed the read path on two cursors, one over `case_history` and one over the attribute-value history, and required any sync path to enforce the same scopes as row-level security, with parity tested. Neither cursor covers Comments, Views, Documents, Records being created, Assignments, or a Case retitled by its Record, and two feeds have no common order. The `events` table already had everything the read path needs. It is written in the transaction of each change. Its `sequence` rises in commit order within an Organization. Row-level security scopes it by Project. Every command and most soft writes already emitted to it.

The leaders build on one ordered log:

- Linear's sync engine streams one log of changes with a `lastSyncId`. Every mutation answers the id its change took, and a client applies the deltas after its own id.
- Replicache and Zero keep a cookie or cursor per client, and the server answers the changes after it.

Outside systems hear from the same feed: a Webhook delivers its events to a URL ([ADR 0018](0018-integrations-and-the-extension-platform.md)).

## Decision

### 1. The events table is the replication log

`events` is the replication log: one ordered feed of changes, filtered by row-level security, naming the rows each change touched. Three readers read it: the SSE stream, `get-sync-delta`, and Webhooks (section 3). The same table is the outbox through which external effects leave after commit ([ADR 0002](0002-pure-engine-verification-on-save.md), section 9).

The history tables stay the record ([ADR 0001](0001-dual-sources-of-truth.md)). An event is how a reader learns what to read again, never what a row holds, and `events` is never consulted for audit; the history and audit tables answer that.

### 2. The cursor is the sequence, in commit order

The cursor is `events.sequence`, a global, monotonic identity, so an Organization's sequences have gaps. Within an Organization it rises in commit order, and ids never order the feed. How it is assigned under the Organization's events lock is in [DECISIONS.md](../../DECISIONS.md), the entry on the event stream reading in commit order. Every response names a position in the feed as `meta.sync_id`, and the stream's message ids are positions too ([API and MCP surface](../api-surface.md), REST conventions).

### 3. An event names rows, and each reader reads them

An event names rows: its subject and its Case, and the others its type names ([API and MCP surface](../api-surface.md), Events). It never needs to carry their content, since each reader reads the rows it names.

- **The SSE stream** sends the events in the feed's order. How it resumes after a position, and when it sends `reset` instead, is in API and MCP surface, REST conventions, and the client's half in [client architecture](../client-architecture.md), The client store.
- **`get-sync-delta`** answers the events after a cursor with the current rows they name, read as the caller in one transaction, in the shapes the list and detail reads already answer. It answers rows at the caller's API version, like any read. Its fields, its tombstones, and the read each model mirrors are in API and MCP surface, Sync.
- **A Webhook** is the one reader whose body carries ids alone: the event's id and type, the subscription's API version (its owner's pin when the subscription was created), the time the event was created, and the ids of the rows it names: subject, Project, and Case. It carries no content, `case.command_applied`'s history entry included. Its receiver reads the rows through `get-sync-delta` or the read operations with its own credential, so access is checked when it reads, and so a Webhook needs no versioning of its own ([ADR 0019](0019-api-versioning.md), section 8). The field names are in API and MCP surface, Apps, webhooks, and chat.

### 4. An event is read as its subject is read, with parity tested

A client that keeps rows makes the feed and the delta an access-control surface. They enforce the same scopes as row-level security ([ADR 0008](0008-authorization-in-row-level-security.md), section 2), with the same `project.read` filters as the reads they mirror, and parity is tested: a caller without access gets a tombstone or nothing, never content.

An event is read as its subject is read, and each reader reads as its owner: the stream as its session's Actor, the delta as its caller, and a Webhook as the Member or App Actor it belongs to, so it delivers only the events its owner can read ([ADR 0018](0018-integrations-and-the-extension-platform.md), section 2). The Organization's System Actor reads every event. The event's writer reads every one but an event whose subject's own reader rule keeps the writer out, as the inbox events' rule does ([ADR 0016](0016-inbox-personal-notification-state.md), section 4).

The reader rule of each kind of subject is in the specifications ([data model](../data-model.md), Collaboration and access; [tenancy and authorization](../tenancy-and-authorization.md), Row-level security), and the inbox events' is ADR 0016's.

### 5. Every write emits, or says why not

Every registry write and every job kind either emits an event in its tests or is listed, with its reason, in `packages/service/src/registry-coverage.test.ts`. The events that cover writes which once changed rows silently are in API and MCP surface, Events.

Work that commits later than the write that caused it, such as a Record change's re-evaluation of its open Cases, arrives as later events with later sequences.

## Alternatives considered

- **Cursors over the history tables (ADR 0003's first read path)**, rejected. There would be two feeds with no common order, and neither covers Comments, Views, Documents, Assignments, or projections.
- **Logical replication (ElectricSQL, a WAL-reading proxy)**, rejected for now. Row-level security does not apply to replication slots, so parity would be a second implementation of every policy. It also adds a process [ADR 0004](0004-modular-monolith-on-postgres.md) does not need.
- **Full row content in every payload**, rejected. A payload is written once, for every reader, so it cannot be shaped per reader under row-level security. It would also duplicate the history.

## Consequences

- Every new write must emit, or be listed as exempt with its reason, and the coverage test fails until it is.
- Parity is a standing security obligation. A new kind of subject with a reader rule of its own adds a branch to the events policy, with its test.
- The writer's events lock is held for a few inserts per transaction ([DECISIONS.md](../../DECISIONS.md), the entries on events written last, by the transaction, and on the Case's row lock); it is revisited if a single Organization's write rate makes it the bottleneck.
