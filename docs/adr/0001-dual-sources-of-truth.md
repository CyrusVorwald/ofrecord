# ADR 0001 — Dual sources of truth: temporal attribute values and an append-only firing log

**Status:** Accepted, 2026-09-12

## Context

The product is a system of record for reviews and approvals. An auditor asks two distinct questions: *what data was true at time T* and *what process actions occurred, by whom, in what order*. Both are non-negotiable: value-level attribute history, an append-only firing log with storage-layer immutability, and the rule that the two are joined, never merged. Reports must be deterministic under `as_of`.

## Decision

Data history and process history live in two separate stores, each the sole truth for its half.

- Attribute values are temporal rows in `attribute_values`: every value carries `active_from`, `active_until`, and `created_by`. Writing a value closes the previous row by setting `active_until` and inserts a new one; value contents are never updated. The current value is the row where `active_until IS NULL`; an `as_of` query filters `active_from <= t AND (active_until IS NULL OR active_until > t)`.
- Every engine transition firing is appended to `firing_log`: Case, Process version, transition, Actor, channel, marking before/after, Decision, Evidence IDs, Policy version IDs, Run ID, timestamp.
- Immutability is enforced at the storage layer, not by convention: the application role holds `SELECT, INSERT` only on `firing_log` and `decisions` (`REVOKE ALL` first), and on `attribute_values` may `UPDATE` only the `active_until` column (grant model validated on branch `spike/pre-adr-prototype`).
- The two histories are joined only when assembling audit exports (the Audit package, `as_of` reports). No table, view, or service merges them into a single event stream.

## Alternatives considered

- **One unified event log (full event sourcing)** — rejected. Under event sourcing, state is derived by replay, so `as_of` correctness becomes a property of replay code (at its historical versions, through every event upcaster) rather than a property of stored rows; an auditor must trust the program that reconstructs the value instead of reading the value. Event-schema evolution compounds over government retention periods, and CQRS-style projection lag conflicts with firings, whose guards must evaluate against current state in one serializable transaction. This design keeps the halves of event sourcing that serve audit (append-only history, compensating events, the log as change feed) and rejects derived truth: state is truth, events are evidence.
- **Trigger-maintained shadow audit tables** — rejected: the primary table stays overwritable, so history is derivative rather than the truth; fails the requirement that the application role cannot UPDATE or DELETE firing-log rows.
- **`temporal_tables` extension / system-versioned tables** — rejected: extension availability is inconsistent across the managed Postgres offerings in government boundaries; plain tables and grants work everywhere.
- **Application-level discipline only (soft deletes, "don't update" convention)** — rejected: not enforceable; the database role itself must be unable to UPDATE or DELETE firing-log rows.

## Consequences

- `as_of` reporting is deterministic and cheap: no replay, no reconstruction, one filter predicate per read.
- The change feed needed for read-path sync already exists: the firing log plus attribute history is the feed, with no second bookkeeping (see ADR 0003).
- Negative: the firing log grows forever. Partitioning (by tenant or time) and an archival tier are unscheduled work this decision creates; nothing here blocks them.
- Negative: every attribute read carries the temporal filter; the partial index on `active_until IS NULL` is load-bearing and must be preserved through schema changes.
- Negative: there is no in-place correction. Mistaken data gets a new value; mistaken decisions get a compensating firing (ADR 0003). Support tooling must be built around that constraint, not around UPDATE.
