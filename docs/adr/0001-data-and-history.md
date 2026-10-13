# ADR 0001: Data and history: temporal values, an append-only case history, and visibility in row-level security

**Status:** Accepted. Consolidates ADRs 0001 and 0008 on 2026-10-13; each part keeps the date it was first accepted, given in its section; the records it replaces are in the repository's history. It relates to the engine of [ADR 0002](0002-architecture.md), the `events` table of [ADR 0003](0003-writes-sync-and-undo.md) (sections 1 and 2), and the Agents of [ADR 0017](0017-people-and-agents-decide.md), which act here as Actors.

## Context

An auditor asks two distinct questions: what data was true at a time, and which actions occurred, by whom, in what order. Reports must be deterministic under `as_of`, and the application's database role must be unable to alter history. Row visibility follows the Organization tree with its ownership and monitoring edges, Projects, Roles granted Organization-wide or per Project, and per-Case Shares scoped to Requirements and Attributes. Every surface must answer which rows a person sees the same way, and auditors must be told where that is enforced. A boundary install is one image ([ADR 0002](0002-architecture.md)) with no outbound calls ([ADR 0005](0005-agency-boundary-delivery.md)). Evidence: `docs/research/authorization.md`.

## Decision

### 1. Data history and case history: two stores, each the sole truth for its half

First accepted 2026-09-12.

- Attribute values are temporal rows with `active_from`, `active_until`, and their Actor. Writing one closes the previous row and inserts a new one; contents are never updated.
- Every command applied to a Case is appended to `case_history`.
- The two are joined only for an Audit package and `as_of` reads, and nothing merges them into one history: the `events` table of [ADR 0003](0003-writes-sync-and-undo.md) only names the rows a change touched and is never consulted for audit.
- Grants, not convention, keep them immutable. The application role holds only `SELECT, INSERT` on `case_history`, and may update only `superseded_by_history_id` on `decisions` and `active_until` on `attribute_values`.

### 2. Visibility in row-level security

First accepted 2026-09-13.

- The database enforces row visibility through row-level security. The service checks operation permission against Role grants. The engine checks eligibility, authority, and separation of duties under the Case row lock.
- Policies read the session settings `app.actor_id` and `app.organization_id`, which the service sets per request or job. Set-producing functions derive the visible Organizations, Projects, and, in Phase 2, shared Cases from the grant tables in the same snapshot as the data. [Tenancy and authorization](../tenancy-and-authorization.md), Row-level security, lists them.
- In Phase 2, Share scope is stored normalized, so filtering by Requirement and Attribute is a join. A Share recipient never writes under its own session: the service checks scope and eligibility, then runs the command under the owning Organization's session with the recipient recorded as Actor.
- The visibility rules are also a SpiceDB schema with the isolation fixture as assertions (`docs/research/authz/`). It is a test oracle with no runtime role: CI runs it on every pull request, and every rule it asserts must hold in SQL.

## Alternatives considered

- **Full event sourcing**, rejected: `as_of` correctness would rest on replay code at its historical versions, not on stored rows an auditor reads; schema evolution compounds over government retention periods; projection lag conflicts with rules evaluated against current state in one transaction.
- **Trigger-maintained shadow audit tables**, rejected: the primary table stays overwritable, so history is derivative.
- **System-versioned tables through an extension**, rejected: managed Postgres in government boundaries does not reliably offer it.
- **Application discipline alone**, rejected: not enforceable.
- **SpiceDB as a service**, rejected: a second enforcement point that can disagree with the database; cross-tenant Shares would need tenant isolation bypassed on the service's say-so; revocation becomes a dual write with a consistency window; authorization history lasts only its garbage-collection window; every boundary image gains a Go service with its own database and default telemetry; no government or FedRAMP evidence.
- **OpenFGA, Ory Keto, Permify, Cerbos, Oso**, rejected likewise, plus weaker consistency, copyleft, or infrastructure unfit for one image.
- **A homegrown relationship engine in Postgres**, rejected as a general engine: a small Project set, a small Share exception set, and Attribute scoping by column need no reverse lookup. Its set-producing function, evaluated once per statement, is adopted.

## Consequences

- An `as_of` read is one filter predicate, with no replay. Every Attribute read, current ones included, carries the temporal filter, and the partial index on current values must survive schema changes.
- Nothing is corrected in place. Mistaken data gets a new value; a mistaken Decision is superseded by reopening the Requirement and deciding again, or by an Override. Support tooling is built around that.
- The case history grows forever; partitioning and archival are unscheduled work.
- Authorization history is rebuilt from the interval columns on grants, edges, and Shares, as data history is.
- One auditor statement covers visibility: these policies, keyed by these settings, tested by this suite.
- No reverse index exists beyond the Organization tree; the evaluation answers who could act on a Requirement.
- Roll-ups across ownership edges become a recursive query in the Organization-set function when Phase 2 needs them.
- Revisit if cross-deployment federation, per-Record sharing at very large scale, or a customer requirement for a standalone policy service appears. The tuples derive from existing tables.
