# ADR 0003: Writes: soft data, commands, and undo

**Status:** Accepted 2026-10-09. Restructured 2026-10-13: absorbs ADR 0013 (accepted 2026-10-10), undo as a second write the server judges and a held delete; the sync invariants moved to [ADR 0012](0012-events-are-the-replication-log.md), and the toast, with ADR 0014's timing and place, to [client architecture](../client-architecture.md) and [DECISIONS.md](../../DECISIONS.md).

## Context

The product aims for the responsiveness of the best collaboration tools, but its commands are legal events: a Decision is immutable, checked against authority and rules, and lands in an append-only log. An approval that client-side conflict resolution could reorder or roll back is not evidence.

This record first promised soft data "ordinary undo" without saying what it is. Linear, Gmail, and Superhuman, the products OfRecord measures its responsiveness against, do one thing: the change is made at once, a toast says so, and Undo in it reverses it for a few seconds. Gmail holds a sent message for that time and sends it only once the toast closes, so its Undo sends nothing. OfRecord makes and says a reversible change the same way ([product principle 11](../product-principles.md)); what its Undo does is decided here.

## Decision

### 1. Every write is soft data or a command

Every write belongs to one of two classes: soft data, which the client may show before the server confirms it (section 2), and commands, which it shows only once the server has (section 3). Two write paths mean two disciplines, so every new write is classified and the classification reviewed.

### 2. Soft data may be shown before the server confirms it

Soft data may be optimistic: applied locally, synced through the change feed ([ADR 0012](0012-events-are-the-replication-log.md)), and undoable (sections 5 and 6). It includes Comments, read markers, Inbox state, View preferences, Record edits (`update-record`), and administration. A Case's own value is not soft data: setting it is `set-fact`, a command. How the client applies a soft write, and rolls it back on a refusal, is in [client architecture](../client-architecture.md), Write paths.

### 3. A command shows only what the server confirmed

Commands are server-authoritative transactions with authority and rule checks: starting a Case; deciding, reconfirming, adding Evidence, setting a fact, waiving, and overriding a Veto; adding, removing, or reopening a Requirement; reassigning; claiming or releasing a pool Assignment; and closing, reopening, or migrating a Case. Each is one transaction under the Case row lock ([ADR 0002](0002-pure-engine-verification-on-save.md), section 9), in which the engine checks eligibility, authority, and separation of duties ([ADR 0008](0008-authorization-in-row-level-security.md), section 1).

The UI renders a command's result only from confirmed server state, so a command is never optimistic ([product principle 4](../product-principles.md)). The client's one path for commands is in client architecture, Write paths.

### 4. Offline, a decision write never replays silently

Offline decision writes never silently replay: either decision actions are disabled offline, or a pending intent requires live re-confirmation. The client took the first. It disables decision actions offline with a visible reason and never queues a command ([product principles](../product-principles.md), Surfaces; client architecture, Write paths), so a pending intent and its live re-confirmation are not built.

### 5. Undo is a second write the server judges

Undo sends the write that reverts a soft write; it is not a local rollback. The exception is a held delete, which was never sent (section 6). An update is put back against the time it was stored, a deleted View is made again under its id, and a Snooze is ended (the Inbox's, [ADR 0016](0016-inbox-personal-notification-state.md)). How the revert is built from what the write changed in the client store is in client architecture, Toasts and undo and The client store.

Because Undo is a write, the server judges it and can refuse it, as when someone else changed the View in between. A refused undo says why where the reader sees it, since the control that made the change may be gone (client architecture, Toasts and undo).

Undo exists only while its toast is open, the window in which the change is still the reader's own. Its length is a value, `UNDO_MS`, in [DECISIONS.md](../../DECISIONS.md), the entry on Values the ADRs stated until they were consolidated.

### 6. Only a delete is held

A delete whose send can wait is held while its toast is open, as Gmail holds a sent message: shown at once as the server will show it, sent only once the toast closes other than by Undo, so Undo sends nothing, and sent at once if the page unloads. Only a delete, which the reader most often regrets at once, is held. Every other soft write, an update or a share, is sent at once and undone by the write that reverts it (section 5).

### 7. Undoing a command is another command, and a Decision has no undo

Take and Release, the two commands one press sends (claiming and releasing a pool Assignment), are said in a toast whose Undo sends the other command, judged afresh by the server like any other.

A Decision has no undo ([product principle 4](../product-principles.md)). Reversing one takes later commands: a Reopen and a new Decision. An Override (`override-veto`) reverses only a Veto ([case model](../case-model.md), Commands).

## Alternatives considered

- **Full local-first, all writes optimistic**, rejected: merge and rollback semantics are incompatible with rule-checked immutable records.
- **A CRDT store**, rejected: convergence by merge function contradicts server-side rules as the single arbiter of commands.
- **An undo history the reader walks back through**, as an editor keeps, rejected: writes are shared with others at once, so undoing one long after it was made would overwrite their work.
- **A held send for every soft write**, rejected: an update or a share that waits for its toast to close shows another tab stale data.

## Consequences

- Decision UX carries network latency and is unavailable offline. Surfaces show a command's pending and confirmed states distinctly.
- Emailed pages and the External Participant portal stay server-rendered HTML, excluded from sync.
