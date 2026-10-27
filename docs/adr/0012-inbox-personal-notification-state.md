# ADR 0012: Inbox, personal notification state

## Context

My work answers "what is mine to do", and the Inbox answers "what happened that involves me". An Inbox row is a stack of notices about one Case, with state that belongs to the reader alone: read, Done, snoozed. Every notice reaches the inbox; channels only add delivery. What the Inbox lists, and what Done, snooze, and following mean, are the [glossary](../glossary.md)'s and the [API and MCP surface](../api-surface.md)'s, Notices and Inbox.

## Decision

### 1. State lives per group, beside the frozen notices

A `notifications` row is frozen once sent or dropped, so inbox state cannot live there. It lives in `inbox_states`: one row per Member and group, where a group is a Case's notices, one notice about no Case, or the Member's automatic reminders together (`reminders:<actor id>`, wave 7, IW-2; a caller pinned to API version 2026-10-11 is never shown it, by the change module of 2026-10-21). Each automatic reminder repeats an ask My work already lists, so one row of them, "6 reminders · 4 still wait on you", keeps mentions and replies in view, as Ramp sends one digest beside its reminder cadence; Done clears them all, and a newer reminder reopens the row with only itself, as any group does. Due soon, overdue, an escalation, a Return, and a reminder a person sent by hand stay with their Case: they interrupt, or name who asked. The badge leaves the reminders' row out, since My work beside it counts every ask the row repeats, as Slack keeps To-dos apart from Activity's badge. The row holds the Member's read and Done marks over the group and their snooze of it. The group keys and the columns are in the [data model](../data-model.md), `inbox_states`, and the [API and MCP surface](../api-surface.md), Inbox.

Read and Done are high-water marks over the group's notices, as `case_reads` marks comments read: a notice newer than the read mark is unread, and one newer than the Done mark brings a Done group back. It comes back with only what is new. Group marks match how every action applies, to the whole group, need no row per notice, and reopen a Done group on a new notice without a write.

Amended 2026-10-27 (wave 7, daily walkthrough D-5, D-12, and their review): a notice about no Case is its own group, `notice:<id>`, and the news of a delegation, `delegated` and `delegation_ended`, is such a notice, since it is about a person's decisions across Projects, not one Case; a `delegation_ended` notice withdrawn by Undo inside its hold is never listed. A decision moves the decider's own marks, the one write to inbox state that is not the reader's own act on a row: deciding marks the Case's group Done when nothing on the Case still waits on them, and only read while another ask does or the group holds an unread mention, reply, or Return, decided from the same read of the group the marks move to, under the group's lock; a mention, reply, or Return holds its case as it is written, which a command holds from its start, and is dated after the marks it then finds, so one written during a decision reopens the row; locks are taken in one order, case rows, then the Member's inbox, then its groups, as Linear marks an issue's notifications read once you act on it. A notice held for an Undo window is listed only once the window has passed. It stays soft data: the Inbox offers Undo of the Done, never of the decision.

### 2. Inbox state is personal, never the record

Inbox state is personal: it is never part of the case record ([ADR 0001](0001-dual-sources-of-truth.md)) or an Audit package, and a snooze or a Done is not a Decision. It is soft data ([ADR 0003](0003-two-class-write-model.md)).

### 3. A notice is its recipient's alone

The `notifications` read policy narrows to the recipient and the System Actor, still only while they read its Case ([ADR 0008](0008-authorization-in-row-level-security.md); [tenancy and authorization](../tenancy-and-authorization.md), Row-level security).

Notices are written as the System Actor, so whoever caused one, who could otherwise read it back, never learns who was told. The projection repair that counts earlier notices ([DECISIONS.md](../../DECISIONS.md), the entry on one notice per recipient per kind per Assignment) reads as the System Actor too.

### 4. Inbox events are the recipient's alone

The event of a new notice and the event of a change to inbox state go into `events`, the one ordered feed ([ADR 0011](0011-events-are-the-replication-log.md)). Each is read only by the Member its payload names and by the System Actor. Their names and payloads are in the [API and MCP surface](../api-surface.md), Events. This is the inbox's branch of ADR 0011's rule that an event is read as its subject is read: the writer branch of the events policy leaves them out, and a notice's event is written as the System Actor.

## Alternatives considered

- **A row of state per notice**, rejected. It needs a mark of every notice on each read and Done, and a new notice would not reopen a Done group without extra logic.
- **A second stream for the inbox's events**, rejected, to keep one feed filtered by row-level security, as ADR 0011 wants.
- **A recipient column on `events`**, rejected. It is cleaner to index, but every other event would carry a null, and the payload already names the recipient.

## Consequences

- A reader of a Case does not read other people's notices on it. A test or a report that needs them reads as the System Actor.
