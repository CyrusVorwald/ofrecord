# ADR 0015: Inbox, personal notification state

**Status:** Accepted. Supersedes ADR 0012's line on a snooze's event ("A snooze's event (`assignment.snoozed`) is read only by the Member whose snooze it is"), which now reads for the inbox's events; and the snooze on My work that Wave 2 shipped (`assignment_snoozes`, `snooze-assignment`, `unsnooze-assignment`). Every other part of ADR 0012 stands.

## Context

OfRecord told people of work only by email. My work had grown inbox traits: unread comment counts, a Comments group, and a snooze on assignments. Linear keeps two things apart (the Linear inbox teardown, 2026-10-11): My issues answers "what is mine to do", and the Inbox answers "what happened that involves me". An Inbox row is a stack of notifications about one issue, with state that belongs to the reader alone: read, deleted (archived), snoozed. Linear's settings say "all notifications will still appear in your inbox"; channels only add delivery. The owner decided (2026-10-11): the Inbox is a notification feed separate from My work and the first page after sign-in; snooze moves to the Inbox and My work drops it; following is automatic with an explicit Follow and Unfollow; the removal verb is "Done"; email preference "off" still creates the inbox item.

Two things are not in question: decisions are never optimistic (principle 4), and model-written text never reaches a person (ADR 0009).

## Decision

- **State lives per group, beside the frozen notices.** A `notifications` row is frozen once sent or dropped, so inbox state cannot live there. `inbox_states` holds one row per Member and group: `case:<case id>` for a Case's notices, Linear's `issue#<id>` stack, or `notice:<notice id>` for one about no Case. Read and Done are high-water marks (`read_through`, `done_through`) over the group's notices, as `case_reads` marks comments read: a notice newer than the mark is unread, or brings a Done group back. A row per notice was the alternative; group marks match how every action applies (Linear reads, deletes, and snoozes every notification in a stack), need no row per notice, and reopen a Done group on a new notice without a write. A Done group comes back with only what is new, as Linear's archived notifications stay archived.
- **Snooze wakes on a newer notice.** `snoozed_at` beside `snoozed_until` lets a notice newer than the snooze show the group at once, as Gmail and Linear show a new message on a snoozed thread. When the time comes the resurface job stamps `unsnoozed_at`, and a group sorts by the later of its newest notice and `unsnoozed_at` (Linear's `movedToInboxAt`), so it comes back at the top.
- **Every notice reaches the inbox.** The inbox lists a Member's notices whatever their email did: sent, held, or dropped for a preference or as read. Preferences govern email alone. An email-only notice (`resent`, `invited`, `digest`) is not listed.
- **Following.** A Member follows a Case they started, were asked on, decided on, commented on, or were mentioned or replied to in, as Linear subscribes the people on an issue; `case_follows` records an explicit Follow or Unfollow, which overrides that. Two inbox kinds follow from it: `decided`, on each Decision, and `commented`, on each comment but to those its mention or reply notice told. Nobody is told of their own act. Both reach the inbox alone for now, recorded dropped for email as a kind turned off is, until each has an email and a setting.
- **A notice is its recipient's alone.** The `notifications` read policy narrows to the recipient and the System Actor, still only while they read its Case. Notices are written as the System Actor, so whoever caused one, who could otherwise read it back, never learns who was told; the projection repair that counts earlier notices reads as the System Actor too.
- **Inbox events are the recipient's alone.** `notification.created` and `inbox_state.changed` go into `events` and are read by the Member their payload names (`actor_id`) and the System Actor; the writer branch of the events policy leaves them out, and a notice's event is written as the System Actor. This keeps one RLS-filtered feed, as ADR 0012 wants, rather than a second stream or a recipient column on every event.

- **Operations are soft writes over groups.** `list-inbox`, `get-inbox-count`, `mark-inbox-read`, `mark-inbox-unread`, `mark-all-inbox-read`, `mark-inbox-done`, `undo-inbox-done`, `mark-read-inbox-done`, `snooze-inbox`, `unsnooze-inbox`, `follow-case`, `unfollow-case` (docs/api-surface.md, Inbox). Read and Done take an optional `through`, never past now, as `mark-case-read` does, so a notice that arrives after the reader looked is not swallowed. A write answers each group's marks before, and Undo sends them back. The inbox row carries what a two-line row and its pane need: the case's number, title, and state, the main notice's kind, actor, reason, excerpt, requirement, and comment.
- **A main notice by Linear's rule.** Unread first; then a Return or an overdue deadline, which ask the reader to act; then a mention or a reply from the last 72 hours; then the newest. OfRecord has no reaction kind, so Linear's "a reaction never leads" has nothing to apply to yet.
- **Couplings.** A Decision marks the decider's group of its Case read in its transaction; it never marks it Done (the owner's decision), so the row stays until the next notice or Done. Viewing a case (`mark-case-read`) marks the group read unless it holds an unread overdue, Return, or System notice, Linear's `markNonImportantNotificationsAsRead`; with group marks the whole group stays unread then, rather than its other notices alone.
- **Sync.** `get-sync-delta` answers an `inbox` model, named by group key, from either inbox event.

## Alternatives

- A row of state per notice (the teardown's first option): closest to Linear's model, but a mark of every notice on each read and archive, and a new notice would not reopen a Done group without extra logic.
- Keeping snooze on My work beside the Inbox's (Superhuman's model): the owner chose one snooze, and an overdue assignment that must stay in view (principle 2) already argued against hiding work.
- A recipient column on `events`: cleaner to index, but every other event would carry a null, and the payload already names the recipient.

## Consequences

- My work loses snooze; `list-assignments` loses its `snoozed` filter and field; the `assignment_snoozes` table and `assignment.snoozed` event go. Demo data is disposable, so nothing is migrated.
- A reader of a Case no longer reads other people's notices on it; a test or a report that did reads as the System Actor.
- Inbox state is personal and never part of the case record or an Audit package. Snoozes and Done are not decisions.
