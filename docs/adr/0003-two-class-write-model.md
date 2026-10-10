# ADR 0003: Two-class write model: optimistic soft data, server-authoritative commands

**Status:** Accepted. Its read-path line ("Read-path sync is a per-tenant cursor over the case history and attribute-value history...") is superseded by [ADR 0011](0011-events-are-the-replication-log.md): the `events` table is the replication log, and the history tables stay the record. Its sentence "Soft data gets ordinary undo." is superseded by [ADR 0012](0012-undo-in-a-toast.md).

## Context

The product aims for the responsiveness of the best collaboration tools, but its commands are legal events: a Decision is immutable, checked against authority and rules, and lands in an append-only log. An approval that client-side conflict resolution could reorder or roll back is not evidence.

## Decision

Every write belongs to one of two classes.

- **Soft data** (comments, drafts, pre-decision attribute edits, Views) may be optimistic: applied locally, synced, undoable.
- **Commands** (Decisions, waivers, Requirement changes, Evidence binding) are server-authoritative transactions with authority and rule checks. The UI renders command results only from confirmed server state.

Invariants any sync implementation must satisfy:

- Read-path sync is a per-tenant cursor over the case history and attribute-value history. The `events` outbox exists for notification delivery and is not a truth store. (Superseded by ADR 0011: the cursor is `events.sequence`, and the history tables remain the truth.)
- The sync path enforces the same scopes as row-level security. A client with a local cache makes sync an access-control surface; parity is tested.
- Offline decision writes never silently replay. Decision actions are disabled offline, or a pending intent requires live re-confirmation.
- Decisions have no undo. Reversal is a reopen and a new Decision, or an override. Soft data gets ordinary undo.

The client design that implements this, and the rules that keep Phase 3 replication additive, are in `docs/client-architecture.md`. Commands go through one dedicated hook and never through an optimistic collection write. Phase 3 adds read-path partial replication; the vendor is recorded in DECISIONS.md and may change without superseding this ADR. The classes and invariants may not.

## Alternatives considered

- **Full local-first, all writes optimistic**, rejected: merge and rollback semantics are incompatible with rule-checked immutable records.
- **Request/response only, permanently**, rejected for Phase 3 and beyond: high-churn collaboration surfaces need a synced read path. It is the correct choice for Phases 1 and 2.
- **CRDT store**, rejected: convergence by merge function contradicts server-side rules as the single arbiter of commands.
- **Replicache, Zero**, rejected on maturity at evaluation time.

## Consequences

- Decision UX carries network latency and is unavailable offline. Surfaces show pending and confirmed states distinctly.
- Two write paths mean two disciplines; every new write is classified and the classification reviewed.
- RLS parity at the sync proxy is a standing security obligation once replication ships.
- Email and portal surfaces stay server-rendered HTML, excluded from sync.
