# ADR 0003 — Two-class write model: optimistic soft data, server-authoritative firings

**Status:** Accepted, 2026-09-12. The write-class policy and sync invariants below are commitments; the named sync vendors are current intent only — this ADR does not freeze them.

## Context

The product aims for the responsiveness of the best collaboration tools, but its firings are legal events: a Decision is immutable, guard-checked (eligibility, separation of duties, required Evidence), and lands in an append-only log (ADR 0001). An "approval" that client-side conflict resolution could reorder or roll back is not evidence.

## Decision

Every write belongs to one of two classes, and the class determines its path.

- **Soft data** — comments, drafts, pre-decision attribute edits, Views — may be optimistic: applied locally, synced, undoable.
- **Firings** — Assignment completion, Decisions, Evidence binding — are server-authoritative transactions with guard evaluation. Never optimistic. The UI renders firing results only from confirmed server state; optimism for firings does not exist even in memory.

Consequent invariants, which any sync implementation must satisfy:

- Read-path sync is a per-tenant monotonic cursor over the **existing** change feed — the firing log plus attribute-value history (ADR 0001). No second bookkeeping store. The delta endpoint ("changes from cursor A to B") doubles as an auditor-facing primitive.
- The sync path enforces the same permission scopes as row-level security, at the proxy in front of the replication stream. A client with a local cache makes sync an access-control surface; parity with RLS is tested, not assumed.
- Offline decision writes never silently replay. Either decision actions are disabled offline (v1) or a pending intent requires live re-confirmation by the Actor before it fires.
- Decisions have no undo. Reversal is a compensating decision event, itself a firing. Soft data gets ordinary transactional undo.

Current phasing intent: Phases 1–2 use request/response plus SSE invalidation (sufficient at <5,000 users per deployment); Phase 3+ adds read-path partial replication via self-hosted ElectricSQL with TanStack DB as the client store, whose per-action opt-in optimism matches the two-class policy. These vendor selections may change without superseding this ADR; the write classes and invariants may not.

## Alternatives considered

- **Full local-first (all writes optimistic, including decisions)** — rejected: merge/rollback semantics are incompatible with guard-evaluated, immutable decision records.
- **No sync layer at all (pure request/response everywhere)** — rejected: fails the responsiveness goal on high-churn collaboration surfaces; also forfeits the free change feed.
- **CRDT-based store** — rejected: convergence by merge function contradicts server-side guard evaluation as the single arbiter of firings.
- **Replicache / Zero** — rejected on maturity: maintenance mode and pre-beta respectively at evaluation time (2026-09).

## Consequences

- Audit substrate and sync substrate are the same rows; nothing can drift between "what synced" and "what is on the record".
- Negative: decision UX carries network latency and is unavailable offline — by design; product surfaces must communicate pending/confirmed states honestly rather than faking instant success.
- Negative: two write paths mean two disciplines in the codebase; every new write must be classified, and the classification reviewed.
- Negative: RLS-parity at the sync proxy is a standing security obligation; a scope mismatch there is a data leak, so it needs dedicated tests per permission change.
- Email and portal surfaces stay static server-rendered HTML, excluded from sync entirely: every approval action must be completable from an email on a phone over a poor connection.
