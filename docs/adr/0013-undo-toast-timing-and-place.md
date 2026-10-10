# ADR 0013: An undo toast stays eight seconds at the bottom right, and an undo says it was done

**Status:** Accepted. Supersedes ADR 0012's "for five seconds", and the five seconds its alternatives and consequences name. Every other part of ADR 0012 stands.

## Context

ADR 0012 gave a toast's Undo "about five seconds", citing Linear, Gmail, and Superhuman, and the client put the toasts at the bottom left, "as Linear's". The Wave 2 parity audit measured Linear's desktop app on the same interactions: its toast sits at the bottom right and stays about 8.5 s with the pointer away; once an undo is done, Linear says so in a toast of its own ("Undo delete DX-30."). OfRecord's stayed about 5.4 s at the bottom left, and an undo closed its toast with nothing said. The owner's rule is to match the leader unless a doctrine says otherwise, and none does here.

## Decision

- A toast, and so its Undo, stays eight seconds (`UNDO_MS`), the timer paused while the pointer is over it, it holds focus, or the window is in the background.
- From 768 px the toasts sit at the bottom right; on a phone, across the bottom above the decision's bar.
- Several stack, newest in front, and spread out while the pointer is over the stack or focus is in it.
- An undo that is done says "Undone" over the sentence it undid, in a toast of its own; one the server refuses says why, as ADR 0012 has it.
- A held delete waits for the same eight seconds.

## Alternatives considered

- **Keep five seconds**: shorter than the leader the product measures itself against, and a reader who looks away misses the Undo.
- **Restart the timer when the pointer leaves**, as Linear's does: Base UI resumes where it paused, which keeps the toast at least as long as the reader needs it; the difference is under a few seconds and not worth replacing the component.

## Consequences

- A held delete reaches other readers eight seconds late, or at once when the toast is dismissed.
- Tests that wait for a toast to close wait eight seconds, or dismiss it.
