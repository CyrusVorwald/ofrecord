# ADR 0016: Inbox, personal notification state

**Status:** Accepted 2026-10-11. Restructured 2026-10-13: what the Inbox lists, who is told, the operations, and the values moved to the [glossary](../glossary.md), the [API and MCP surface](../api-surface.md), the [data model](../data-model.md), and [DECISIONS.md](../../DECISIONS.md).

## Context

OfRecord told people of work only by email. My work had grown inbox traits: unread comment counts, a Comments group, and a snooze on assignments. Linear keeps two things apart (the Linear inbox teardown, 2026-10-11): My issues answers "what is mine to do", and the Inbox answers "what happened that involves me". An Inbox row is a stack of notifications about one issue, with state that belongs to the reader alone: read, deleted (archived), snoozed. Linear's settings say "all notifications will still appear in your inbox"; channels only add delivery.

The owner decided on 2026-10-11 that OfRecord keeps the two apart as Linear does. What the Inbox lists, and what Done, snooze, and following mean, are the [glossary](../glossary.md)'s and the [API and MCP surface](../api-surface.md)'s, Notices and Inbox. This record decides where a Member's own state over their notices lives, and who reads a notice and its events.

Until this record, whoever read a Case read its notices, and an event's writer read every event it wrote ([ADR 0012](0012-events-are-the-replication-log.md) as first accepted).

## Decision

### 1. State lives per group, beside the frozen notices

A `notifications` row is frozen once sent or dropped, so inbox state cannot live there. It lives in `inbox_states`: one row per Member and group, where a group is a Case's notices, as Linear stacks an issue's notifications, or one notice about no Case. The row holds the Member's read and Done marks over the group and their snooze of it. The group keys and the columns are in the [data model](../data-model.md), `inbox_states`, and the [API and MCP surface](../api-surface.md), Inbox.

Read and Done are high-water marks over the group's notices, as `case_reads` marks comments read: a notice newer than the read mark is unread, and one newer than the Done mark brings a Done group back. It comes back with only what is new, as Linear's archived notifications stay archived. Group marks match how every action applies (Linear reads, deletes, and snoozes every notification in a stack), need no row per notice, and reopen a Done group on a new notice without a write.

### 2. Inbox state is personal, never the record

Inbox state is personal: it is never part of the case record ([ADR 0001](0001-dual-sources-of-truth.md)) or an Audit package, and a snooze or a Done is not a Decision. It is soft data ([ADR 0003](0003-two-class-write-model.md)).

### 3. A notice is its recipient's alone

The `notifications` read policy narrows to the recipient and the System Actor, still only while they read its Case ([ADR 0008](0008-authorization-in-row-level-security.md); [tenancy and authorization](../tenancy-and-authorization.md), Row-level security).

Notices are written as the System Actor, so whoever caused one, who could otherwise read it back, never learns who was told. The projection repair that counts earlier notices ([DECISIONS.md](../../DECISIONS.md), the entry on one notice per recipient per kind per Assignment) reads as the System Actor too.

### 4. Inbox events are the recipient's alone

The event of a new notice and the event of a change to inbox state go into `events`, the one ordered feed ([ADR 0012](0012-events-are-the-replication-log.md)). Each is read only by the Member its payload names and by the System Actor. Their names and payloads are in the [API and MCP surface](../api-surface.md), Events. This is the inbox's branch of ADR 0012's rule that an event is read as its subject is read: the writer branch of the events policy leaves them out, and a notice's event is written as the System Actor.

## Alternatives considered

- **A row of state per notice** (the teardown's first option), rejected. It is closest to Linear's model, but it needs a mark of every notice on each read and Done, and a new notice would not reopen a Done group without extra logic.
- **A second stream for the inbox's events**, rejected, to keep one feed filtered by row-level security, as ADR 0012 wants.
- **A recipient column on `events`**, rejected. It is cleaner to index, but every other event would carry a null, and the payload already names the recipient.

## Consequences

- A reader of a Case no longer reads other people's notices on it. A test or a report that did reads as the System Actor.
