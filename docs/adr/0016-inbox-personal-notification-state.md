# ADR 0016: Inbox, personal notification state

**Status:** Accepted. Consolidates ADR 0016 on 2026-10-13; each part keeps the date it was first accepted, given in its section; the records it replaces are in the repository's history. Inbox writes are soft data with the feed, reader rule, and Undo of [ADR 0003](0003-writes-sync-and-undo.md) (sections 1, 3, 5, and 7), under the row-level security of [ADR 0001](0001-data-and-history.md). [ADR 0017](0017-people-and-agents-decide.md) decides where Drafts show (section 4) and what text a model or an Agent wrote may reach a person, in a notice or the Inbox (section 7).

## Context

OfRecord told people of work only by email, and My work had grown inbox traits: unread comment counts, a Comments group, and a snooze on Assignments. Linear keeps two things apart (the Linear inbox teardown, 2026-10-11). My issues answers "what is mine to do"; the Inbox answers "what happened that involves me", one row per issue, a stack of notifications whose read, archived, and snoozed state is the reader's alone. Linear's settings say "all notifications will still appear in your inbox"; channels only add delivery.

The owner decided (2026-10-11): the Inbox is a notification feed separate from My work and the first page after sign-in; snooze moves to the Inbox and My work drops it; following is automatic, with an explicit Follow and Unfollow; removing a row is Done; turning a kind's email off still creates the inbox item.

## Decision

### 1. Every notice reaches the inbox (2026-10-11)

The inbox lists a Member's notices whatever their email did: sent, held, or dropped for a preference or as read. Preferences govern email alone. It lists the kinds `inboxNoticeKinds` names: every kind but those that are only email mechanics.

### 2. Following (2026-10-11)

A Member follows a Case they started, were asked on, decided on, commented on, or were mentioned or replied to in, as Linear subscribes the people on an issue. `case_follows` records an explicit Follow or Unfollow, which overrides that either way. Two inbox kinds follow from it: one on each Decision, and one on each comment, except to those its mention or reply notice told. Nobody is told of their own act. Each kind has an email and a setting of its own, and at its default it reaches the inbox alone (the DECISIONS.md entry **Following is automatic, with an explicit Follow and Unfollow, and a decision or a comment on a followed case reaches the inbox** holds the kinds and their default).

### 3. State per group, beside the frozen notices (2026-10-11)

A `notifications` row is frozen once sent or dropped, so inbox state cannot live there. `inbox_states` holds one row per Member and group: `case:<case id>` for a Case's notices, or `notice:<notice id>` for one about no Case.

Read and Done are high-water marks (`read_through`, `done_through`) over the group's notices, as `case_reads` marks comments read. A notice newer than the mark is unread, or brings a Done group back with only what is new, as Linear's archived notifications stay archived. Linear reads, archives, and snoozes a whole stack, so group marks match every action, need no row per notice, and reopen a Done group without a write.

### 4. Snooze wakes on a newer notice (2026-10-11)

`snoozed_at` beside `snoozed_until` lets a notice newer than the snooze show the group at once, as Gmail and Linear show a new message on a snoozed thread. At the time, the `resurface-inbox` job stamps `unsnoozed_at`. A group sorts by the later of its newest notice and `unsnoozed_at` (Linear's `movedToInboxAt`), so it comes back at the top.

### 5. A main notice by Linear's rule (2026-10-11)

A row leads with an unread notice before a read one; then a Return or an overdue deadline, which ask the reader to act; then a mention or a reply within a recent window; then the newest. OfRecord has no reaction kind, so Linear's "a reaction never leads" has nothing to apply to yet.

### 6. Soft writes over groups (2026-10-11)

The Inbox's operations ([API surface](../api-surface.md), Inbox) are the caller's own soft writes over groups.

- Read and Done take an optional `through`, never past now, as `mark-case-read` does, so a notice that arrives after the reader looked stays new. A group whose newest notice is stamped after now is marked up to that notice, so it can still be read and Done.
- A write answers each group's marks as they were before, and Undo sends them back.
- A row carries what its two lines and its pane need.
- `get-sync-delta` answers an `inbox` model, named by group key, from either inbox event (section 8).

### 7. Couplings with the Case (2026-10-11)

- A Decision marks the decider's group of its Case read, in its transaction. It never marks it Done (the owner's decision), so the row stays until the next notice or Done.
- Viewing a Case (`mark-case-read`) marks its group read unless the group holds an unread overdue, Return, or System notice, as Linear's `markNonImportantNotificationsAsRead` spares those. Because read is a mark per group (section 3), the whole group then stays unread, where Linear leaves only those notices unread.

### 8. Notices and their events are the recipient's (2026-10-11)

- The `notifications` read policy is the recipient and the System Actor, still only while they read its Case. Notices are written as the System Actor, so whoever caused one, who could otherwise read it back, never learns who was told. The projection repair that counts earlier notices reads as the System Actor too.
- `notification.created` and `inbox_state.changed` go into `events`, the one feed of [ADR 0003](0003-writes-sync-and-undo.md) (section 3), and are read by the Member their payload names (`actor_id`) and the System Actor. The events policy's writer branch leaves them out, and a notice's event is written as the System Actor.

## Alternatives considered

- **A row of state per notice** (the teardown's first option), rejected: closest to Linear's model, but each read and Done would mark every notice, and reopening a Done group would need extra logic.
- **Snooze on My work beside the Inbox's** (Superhuman's model), rejected: the owner chose one snooze, and an overdue Assignment must stay in view (principle 2), which already argued against hiding work.
- **A second stream for inbox events, or a recipient column on `events`**, rejected: ADR 0003 keeps one feed, and a column, though cleaner to index, would be null on every other event while the payload already names the recipient.

## Consequences

- My work has no snooze, and `list-assignments` no snooze filter or field.
- A reader of a Case does not read other people's notices on it. A test or a report that must reads as the System Actor.
- Inbox state is personal: never a decision, never part of the case record or an Audit package. Done leaves an Assignment in My work.
- The web app keeps the inbox as the client store's `inbox` model and draws it as Linear's ([Client architecture](../client-architecture.md), The Inbox). Inbox writes are optimistic in the store, with Undo where Linear offers it (Done, snooze, follow). A decision made from the Inbox's pane stays a command, never optimistic (principle 4).
- The web address names the Inbox's oldest-first order `oldest`, so it does not share a name with My work's `order`.
