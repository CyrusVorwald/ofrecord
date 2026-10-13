# ADR 0003: Writes, sync, and undo: soft data and commands, the events table as the replication log, and undo in a toast

**Status:** Accepted. Consolidates ADRs 0003, 0012, 0013, and 0014 on 2026-10-13; each part keeps the date it was first accepted, given in its section; the records it replaces are in the repository's history. The history tables of [ADR 0001](0001-data-and-history.md) stay the record, and its row-level security scopes the feed. Commands run through the engine of [ADR 0002](0002-architecture.md). [ADR 0016](0016-inbox-personal-notification-state.md) decides the Inbox's events and writes. [ADR 0011](0011-integrations-and-the-api.md) applies the payload rule to Webhooks and principle 4 to chat cards. [ADR 0017](0017-people-and-agents-decide.md) decides how the assistant, outside clients, and Agents reach these write paths.

## Context

The product aims for the responsiveness of Linear, Gmail, and Superhuman. But its commands are legal events. A Decision is immutable, checked against authority and rules, and lands in an append-only history. An approval that client-side conflict resolution could reorder or roll back is not evidence.

The owner approved a Linear-style client store on 2026-10-10 (the DECISIONS.md entry **Runtime import: TanStack DB**). Such a store needs one ordered feed of changes, a cursor into it that every response names, and a way to read the rows a change touched. Linear's sync engine streams one log, and every mutation answers the `lastSyncId` its change took; Replicache and Zero keep a cursor per client. The `events` table already fits. It is written in each change's transaction, its `sequence` rises in commit order within an Organization, row-level security scopes it by Project, and every command and most soft writes emit to it.

For a reversible change, the leaders make it at once, say so in a toast, and let Undo in it reverse the change for a short time. Gmail holds a sent message until its toast closes. The Wave 2 parity audit (2026-10-10) drove Linear's desktop app and OfRecord through the same interactions. Linear's toast sat at the bottom right, stayed longer than OfRecord's, and confirmed an undo in a toast of its own ("Undo delete DX-30."). OfRecord's sat at the bottom left and closed on an undo with nothing said. The owner's rule is to match the leader unless a doctrine says otherwise (the DECISIONS.md entry **Parity with Linear on keys, toasts, selection, and loading, as the Wave 2 parity audit measured it**), and none does here.

## Decision

### 1. Two write classes

First accepted 2026-09-12.

Every write belongs to one of two classes. [API surface](../api-surface.md) makes the class a type in each contract's `kind`.

- **Soft data** may be optimistic: applied locally, synced, and undone as sections 6 and 7 say. Comments, read markers, Inbox state, Views, Record edits (`update-record`), and administration are soft. A Case's own Fact (`set-fact`) is a command.
- **Commands** are server-authoritative transactions with authority and rule checks, run through the engine ([ADR 0002](0002-architecture.md), section 3). Decisions, Waivers, Overrides, Requirement changes, and binding Evidence are commands. The UI renders a command's result only from confirmed server state (product principle 4).

Commands go through one dedicated hook, never through an optimistic write to the client store. Each write's class, the hooks, and the rules that keep replication additive are in [Client architecture](../client-architecture.md): Write paths, The client store, and Keeping Phase 3 additive.

### 2. Invariants every sync path keeps

First accepted 2026-09-12.

- The sync path enforces the same scopes as row-level security. A client with a local cache makes sync an access-control surface, so parity is tested (section 5).
- Offline decision writes never silently replay. Decision actions are disabled offline, or a pending intent needs live re-confirmation.
- A Decision has no undo. Reversing one is a Reopen and a new Decision, or an Override.
- The client store's library is a DECISIONS.md runtime import and may change without a new record. These classes and invariants may not.

### 3. The events table is the replication log

First accepted 2026-10-10.

`events` is the replication log: ordered, filtered by row-level security, and naming the rows each change touched. An event tells a client what to read again, never what a row holds. The cursor only tells a client when confirmed state has reached it, so a command still renders only from confirmed state (section 1), and the offline rules of section 2 stand. `events` is never consulted for audit.

- **Cursor.** `events.sequence`, global and monotonic, so an Organization's sequences have gaps. It rises in commit order within an Organization (the DECISIONS.md entry **The event stream reads in commit order, by a sequence assigned under the writer's lock**).
- **Every response names it.** `meta.sync_id` is a sequence, as a decimal string: for a write, the last event it wrote; for a write that wrote none, or a read, the Organization's newest. An idempotent answer is stored after the events, in their transaction, so a replay answers the first `sync_id`.
- **The stream resumes.** The SSE id of every message, heartbeats included, is the cursor. A stream resumes from `Last-Event-ID` or `?after=` within a bound on the number and age of the events it would replay. Past it the stream sends `reset`, and the client reads everything again.

### 4. The payload rule, the delta, and coverage

First accepted 2026-10-10.

- **Payload rule.** An event names rows by its subject and Case, and by `assignment_ids` where its subject is a Requirement's row. It never needs to carry their content. A Webhook's body carries no content either; [ADR 0011](0011-integrations-and-the-api.md), section 4, sets its fields.
- **The delta.** `get-sync-delta` answers the events after a cursor with the current rows they name, read as the caller in one transaction, in the shapes the list and detail reads already answer.
- **Coverage.** Every registry write and every job kind either emits an event in its tests or is listed with a reason in `registry-coverage.test.ts`. Work that commits later, such as a Record change's re-evaluation of its open Cases, arrives as later events with later sequences.

### 5. Reading the feed: parity and tombstones

First accepted 2026-10-10.

- **An event is read as its subject is read.** A Case's event as the Case; a Document's, Record's, or Comment's only where that row is. A View's by its owner, and by the Project while the View is or was shared, which its payload says, since a deleted View leaves no row to check (the DECISIONS.md entry **A View is a preference its owner deletes, and its events are its owner's**). The Inbox's by their recipient ([ADR 0016](0016-inbox-personal-notification-state.md)). The Organization's System Actor reads every event, and an event's writer every one but the Inbox's.
- **The delta mirrors the reads.** It reads its rows as the caller under row-level security and the same `project.read` filters as the reads it mirrors. Tests prove that a caller without access gets a tombstone or nothing, never content.
- **Tombstones.** A named row the caller can no longer read, or that is gone, is answered as `{ model, id }` with no content. Losing a Role emits only an Organization-level `role_grant.changed` or `member.changed`, which names no row. On those, and on `project.changed`, a client checks every row it holds in the scope again and drops each one the reads no longer answer. A Delegation changes whom a decision is for, not who may read what, since its delegate already reads every Case of the Project. So `delegation.changed` reads again only the lists it changes.

### 6. Undo in a toast

First accepted 2026-10-10.

- A soft write the reader may want back is made at once, with no question first (product principle 11). A toast says it, with Undo, which Ctrl or Cmd with Z also presses.
- The toast, and so its Undo, stays for the undo window (`UNDO_MS`). Its timer pauses while the pointer is over it, while it holds focus, or while the window is in the background.
- Where the shell shows its sidebar (the DECISIONS.md entry **The shell is a sidebar and a page header, the screen's height from 768 px**), toasts sit at the bottom right. On a phone they sit across the bottom, above the decision's bar. Several stack, newest in front, and spread out while the pointer or focus is in the stack.
- A toast says only a change that was made. A refusal stays at the control that caused it, except a refused Undo (section 7).

The client rules are in [Client architecture](../client-architecture.md), Toasts and undo.

### 7. What Undo sends, and held deletes

First accepted 2026-10-10.

- Undo sends the write that reverts the change: an update put back against the time it was stored, a deleted View made again under its id, an Inbox snooze or Done taken back ([ADR 0016](0016-inbox-personal-notification-state.md)). A done undo says so in a toast of its own, over the sentence it undid. Undo is a second write, so the server may refuse it, as when someone else changed the View in between; its toast then says why, since its control may be gone.
- A delete whose send can wait is held, as Gmail holds a message. It shows at once as the server will show it, is sent only once its toast closes other than by Undo, and is sent at once if the page unloads. Its Undo sends nothing. Comments are deleted this way.
- Take and Release, the two commands one press sends, are said in a toast whose Undo sends the other command, judged afresh by the server. A Decision has no Undo (section 2).

## Alternatives considered

- **Full local-first, every write optimistic**, rejected: merge and rollback semantics are incompatible with rule-checked immutable records.
- **A CRDT store**, rejected: convergence by a merge function contradicts server-side rules as the single arbiter of commands.
- **Request and response only, permanently**, rejected: high-churn collaboration surfaces need a synced read path.
- **Replicache, Zero**, rejected on maturity at evaluation time.
- **Cursors over the history tables**, rejected: two feeds with no common order, and neither covers Comments, Views, Documents, Records being created, Assignments, or projections.
- **Logical replication (ElectricSQL, a WAL-reading proxy)**, rejected for now: row-level security does not apply to replication slots, so parity would be a second implementation of every policy. It also adds a process the monolith of [ADR 0002](0002-architecture.md) does not need.
- **Full row content in every payload**, rejected: a payload is written once, for every reader, so it cannot be shaped per reader under row-level security. It would also duplicate the history.
- **Status said in place, with a confirmation before each destructive soft write** (the client's earlier rule), rejected: a question for something reversible slows every press to guard a rare one, and a status region only a screen reader hears tells a sighted reader nothing.
- **An undo history the reader walks back through**, as an editor keeps, rejected: writes are shared at once, so undoing one long after would overwrite other people's work. The undo window is the time in which the change is still the reader's own.
- **A held send for every soft write**, rejected: an update or a share that waits shows another tab stale data. Only a delete, which the reader most often regrets at once, is held.
- **Restarting the timer when the pointer leaves**, as Linear's does, rejected: Base UI resumes where it paused, which keeps the toast at least as long as the reader needs it, and the difference is not worth replacing the component.

## Consequences

- Decisions carry network latency and are unavailable offline. Surfaces show pending and confirmed states distinctly.
- Two write paths mean two disciplines. Every new write is classified, and the classification is reviewed.
- Every new write emits, or is listed as exempt with its reason. The coverage test fails until it is.
- Parity is a standing security obligation. A new kind of subject with a reader rule of its own adds a branch to the events policy, with its test.
- The writer holds the Organization's events lock for a few inserts per transaction. Its cost is measured, and revisited if one Organization's write rate makes it the bottleneck.
- Email and portal surfaces stay server-rendered HTML, outside sync.
- The shell has one `Toaster`, and each kind of soft write one hook (`useUndoableWrite`, `useHeldWrite`). A new soft write opts in with one call.
- A held delete reaches other readers one undo window late, or at once when its toast is dismissed.
- A test that waits for a toast to close waits out the undo window, or dismisses the toast.
