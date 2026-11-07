# ADR 0011: The change feed: the events table is the replication log

## Context

The web app keeps a client store that holds rows and keeps them current ([client architecture](../client-architecture.md), The client store). A store like that needs three things from the server: one ordered feed of changes, a cursor into it that every response can name, and a way to read the rows a change touched.

Cursors over `case_history` and the attribute-value history would cover neither Comments, Views, Documents, Records being created, Assignments, nor a Case retitled by its Record, and two feeds have no common order. The `events` table has what the read path needs: it is written in the transaction of each change, its `sequence` rises in commit order within an Organization, row-level security scopes it by Project, and every command and most soft writes emit to it.

Outside systems hear from the same feed: a Webhook delivers its events to a URL ([ADR 0014](0014-integrations-and-the-extension-platform.md)).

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
- **A Webhook** is the one reader whose body carries ids alone: the event's id and type, the subscription's API version (its owner's pin when the subscription was created), the time the event was created, and the ids of the rows it names: subject, Project, and Case. It carries no content, `case.command_applied`'s history entry included. Its receiver reads the rows through `get-sync-delta` or the read operations with its own credential, so access is checked when it reads, and so a Webhook needs no versioning of its own ([ADR 0015](0015-api-versioning.md), section 8). The field names are in API and MCP surface, Apps, webhooks, and chat.

### 4. An event is read as its subject is read, with parity tested

A client that keeps rows makes the feed and the delta an access-control surface. They enforce the same scopes as row-level security ([ADR 0008](0008-authorization-in-row-level-security.md), section 2), with the same `project.read` filters as the reads they mirror, and parity is tested: a caller without access gets a tombstone or nothing, never content.

An event is read as its subject is read, and each reader reads as its owner: the stream as its session's Actor, the delta as its caller, and a Webhook as the Member or App Actor it belongs to, so it delivers only the events its owner can read ([API and MCP surface](../api-surface.md), Apps, webhooks, and chat). The Organization's System Actor reads every event. The event's writer reads every one but an event whose subject's own reader rule keeps the writer out, as the inbox events' rule does ([ADR 0012](0012-inbox-personal-notification-state.md), section 4).

The reader rule of each kind of subject is in the specifications ([data model](../data-model.md), Collaboration and access; [tenancy and authorization](../tenancy-and-authorization.md), Row-level security), and the inbox events' is ADR 0012's.

### 5. Every write emits, or says why not

Every registry write and every job kind either emits an event in its tests or is listed, with its reason, in the coverage test. The events that cover writes which once changed rows silently are in API and MCP surface, Events.

Work that commits later than the write that caused it, such as a Record change's re-evaluation of its open Cases, arrives as later events with later sequences.

## Alternatives considered

- **Cursors over the history tables (ADR 0003's first read path)**, rejected. There would be two feeds with no common order, and neither covers Comments, Views, Documents, Assignments, or projections.
- **Logical replication (ElectricSQL, a WAL-reading proxy)**, rejected for now. Row-level security does not apply to replication slots, so parity would be a second implementation of every policy. It also adds a process [ADR 0004](0004-modular-monolith-on-postgres.md) does not need.
- **Full row content in every payload**, rejected. A payload is written once, for every reader, so it cannot be shaped per reader under row-level security. It would also duplicate the history.

## Consequences

- Every new write must emit, or be listed as exempt with its reason, and the coverage test fails until it is.
- Parity is a standing security obligation. Every kind of event is named in the events policy (`eventSubjectRules` in `packages/db/src/policies.ts`), with its subject's reader rule or as read by whoever reads its scope, and a service test fails on a kind it does not name. There is no catch-all: a kind left out is read by its writer and the System Actor alone. A new kind of subject with a reader rule of its own adds its rule there, with its test: a kind read with its subject's row adds a branch to `event_subject_ids` (`packages/db/sql/session.sql`), one step of the events read's plan.
- The writer's events lock is held for a few inserts per transaction ([DECISIONS.md](../../DECISIONS.md), the entries on events written last, by the transaction, and on the Case's row lock); it is revisited if a single Organization's write rate makes it the bottleneck.
