# ADR 0001 — Dual sources of truth: temporal attribute values and an append-only firing log

**Status:** Accepted

## Context

An auditor asks two distinct questions: what data was true at time T, and what process actions occurred, by whom, in what order. Reports must be deterministic under `as_of`, and the database role the application uses must be unable to alter history.

## Decision

Data history and process history live in two stores, each the sole truth for its half.

- Attribute values are temporal rows: every value carries `active_from`, `active_until`, and its Actor. Writing a value closes the previous row and inserts a new one; contents are never updated.
- Every engine firing is appended to `firing_log`.
- Immutability is enforced by grants, not convention: the application role holds `SELECT, INSERT` only on `firing_log` and `decisions`, and on `attribute_values` may `UPDATE` only `active_until`.
- The two histories are joined only when assembling audit exports and `as_of` reads. No table, view, or service merges them into one event stream.

## Alternatives considered

- **Full event sourcing** — rejected. State derived by replay makes `as_of` correctness a property of replay code at its historical versions rather than of stored rows; an auditor must trust the program instead of reading the value. Schema evolution compounds over government retention periods, and projection lag conflicts with guards that must evaluate against current state in one transaction.
- **Trigger-maintained shadow audit tables** — rejected: the primary table stays overwritable, so history is derivative.
- **System-versioned tables via extension** — rejected: extension availability is inconsistent across managed Postgres offerings in government boundaries.
- **Application discipline only** — rejected: not enforceable.

## Consequences

- `as_of` reads are one filter predicate; no replay.
- The firing log grows forever; partitioning and archival are unscheduled work this creates.
- Every attribute read carries the temporal filter; the partial index on current values must survive schema changes.
- There is no in-place correction. Mistaken data gets a new value; mistaken decisions get a compensating firing. Support tooling is built around that.
