# ADR 0013: Undo for soft writes is a toast, and a delete is held until it closes

**Status:** Accepted. Supersedes ADR 0003's sentence "Soft data gets ordinary undo." The write classes and every other invariant of ADR 0003 stand. Amended by [ADR 0014](0014-undo-toast-timing-and-place.md): a toast stays eight seconds at the bottom right, so "five seconds" below reads eight, and an undo says it was done.

## Context

ADR 0003 promised soft data "ordinary undo" without saying what it is, and the client said every outcome in place, in status regions only a screen reader heard, with an in-place confirmation before each destructive soft write. Linear, Gmail, and Superhuman, the products this one measures its responsiveness against, do one thing instead: the change is made at once, a toast says so, and Undo in it reverses it for about five seconds. Gmail holds a sent message for that time and sends it only once the toast closes, so its Undo sends nothing.

## Decision

- A soft write that the reader may want back is made at once, with no question first (product principle 11), and said in a toast with Undo for five seconds, which Ctrl or Cmd with Z also presses. Undo sends the write that reverts it: an update put back against the time it was stored, a deleted View made again under its id, a snooze ended (now the Inbox's, ADR 0016).
- A delete whose send can wait is held, as Gmail holds a message: shown at once as the server will show it, sent only once the toast closes other than by Undo, and sent at once if the page unloads. Comments are deleted this way.
- Take and Release, the two commands one press sends, are said in a toast whose Undo sends the other command, judged afresh by the server like any other.
- A decision has no undo (product principle 4). Reversing one stays a reopen and a new decision, or an override, as ADR 0003 says.
- A toast says only a change that was made. A refusal stays at the control that caused it.

The client rules are in `docs/client-architecture.md`, Toasts and undo.

## Alternatives considered

- **Status in place, with a confirmation before each destructive soft write** (the rule this replaces): a question for something reversible slows every press to guard a rare one, and a sentence only a screen reader hears tells a sighted reader nothing.
- **An undo history the reader walks back through**, as an editor keeps: a record's writes are shared with others at once, so undoing one long after it was made would overwrite their work. Five seconds is the window in which the change is still the reader's own.
- **A held send for every soft write**: an update or a share that waits five seconds shows another tab stale data; only a delete, which the reader most often regrets at once, is held.

## Consequences

- One `Toaster` in the shell and one hook per kind of write (`useUndoableWrite`, `useHeldWrite`); a new soft write opts in with one call.
- Undo is a second write: it can be refused, as when someone else changed the View between, and says why in a toast, since its control may be gone.
- A held delete reaches other readers five seconds late, or at once when the toast is dismissed.
