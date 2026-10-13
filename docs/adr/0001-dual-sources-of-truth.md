# ADR 0001: Data history and case history

**Status:** Accepted 2026-10-09. Restructured 2026-10-13: the grants and the `as_of` predicate moved to the [data model](../data-model.md), and how a mistaken Decision is reversed to [ADR 0003](0003-two-class-write-model.md); "no replay" now covers Attribute values only, since an `as_of` read of a Case reads its history through today's engine.

## Context

An auditor asks two distinct questions: what data was true at time T, and what process actions occurred, by whom, in what order. Both are asked as of an instant. The answers are evidence only if the same instant always gives the same answer, and only if the application that wrote the history cannot have altered it since.

History lives in Postgres ([ADR 0004](0004-modular-monolith-on-postgres.md)). Inside an agency's boundary, that is a managed Postgres the agency has authorized there ([ADR 0005](0005-agency-boundary-delivery.md)).

## Decision

### 1. Two stores, each the only truth for its half

Data history and case history live in two stores, each the sole truth for its half: Attribute values for data, and the case history for process. Each history is kept in its primary table, in plain Postgres, not in a shadow table beside it and not in tables an extension versions.

The two histories are joined only when assembling audit exports and `as_of` reads. No table, view, or service merges them into one event stream that serves as the record. The change feed names rows changed in either store, but it is never the record and is never consulted for audit ([ADR 0012](0012-events-are-the-replication-log.md), section 1).

### 2. Attribute values are temporal rows

Every value carries `active_from`, `active_until`, and its Actor. Writing a value closes the previous row and inserts a new one; contents are never updated. The columns and their rules are in the [data model](../data-model.md), Attribute values.

### 3. Every command is appended to the case history

Every command applied to a Case is appended to `case_history`, one entry per command, in the order applied. What an entry stores, and how its sequence is kept without gaps, is in the [data model](../data-model.md), History and Decisions.

### 4. Grants, not convention, keep history unalterable

Immutability is enforced by grants, not convention: the database role the application uses cannot alter history, Decisions included. On the history tables it may insert and read; where it may update a column, that column records a later change, and the [data model](../data-model.md) lists each one (Grants for the application role). The immutability test in [security](../security.md) proves the grants.

### 5. Reading as of any instant

Reports are deterministic under `as_of`: the Audit package and every `as_of` read, generated again for the same instant, give the same answer. The ordering and canonical form that make them so are in [Audit package](../audit-package.md), Determinism.

An `as_of` read of Attribute values is one predicate on stored rows, with no replay ([data model](../data-model.md), Attribute values, rule 4). An `as_of` read of a Case takes the last `sequence` recorded by then and reads the case history as that prefix through today's engine ([DECISIONS.md](../../DECISIONS.md), An entry has one instant, and it never falls). Each entry stores the Requirement statuses and Milestones before and after it ([data model](../data-model.md), History and Decisions), so an auditor still reads stored values.

## Alternatives considered

- **Full event sourcing**, rejected. State derived by replay makes `as_of` correctness a property of replay code at its historical versions rather than of stored rows; an auditor must trust the program instead of reading the value. Schema evolution compounds over government retention periods, and projection lag conflicts with rules that must evaluate against current state in one transaction.
- **Trigger-maintained shadow audit tables**, rejected: the primary table stays overwritable, so history is derivative.
- **System-versioned tables through an extension**, rejected: extension availability is inconsistent across managed Postgres offerings in government boundaries.
- **Application discipline only**, rejected: not enforceable.

## Consequences

- The case history grows without bound. Its partitioning and archival are unscheduled work, held in the [backlog](../backlog.md).
- Every read of Attribute values pays for the history, in its predicate and in its indexes ([data model](../data-model.md), Attribute values, rule 3).
- There is no in-place correction. Mistaken data gets a new value, and support tooling is built around that. A mistaken Decision is not corrected in place either; how one is reversed is in [ADR 0003](0003-two-class-write-model.md), section 7.
