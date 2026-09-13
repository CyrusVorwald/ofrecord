# ADR 0008 — Row visibility is enforced in Postgres row-level security; no external authorization service

**Status:** Accepted

## Context

Row visibility depends on an Organization tree with two edge kinds, Projects, Roles granted Organization-wide or per Project, and per-Case Shares scoped to Requirements and Attributes. Every surface must answer "which rows" identically, auditors must be told where enforcement happens, and boundary installs are one image with no outbound calls. Relationship-based authorization services were evaluated as an alternative; the evidence is in `docs/research/authorization.md`.

## Decision

Three questions, three enforcement points, each with one home:

- **Row visibility**: the database, through row-level security keyed by two session settings and three SQL functions that derive visible Organizations, Projects, and shared Cases from the grant tables in the same snapshot as the data. Share scope is stored normalized so Requirement and Attribute filtering is a join.
- **Operation permission**: the service, against Role grants.
- **Eligibility, authority, and separation of duties**: the engine, under the Case row lock.

The visibility rules are also written as a SpiceDB schema with the isolation fixture as assertions (`docs/research/authz/`). It is a test oracle run beside the RLS suite from the Phase 2 Shares package onward; the two must agree. It has no runtime role.

## Alternatives considered

- **SpiceDB as a service** — rejected: a second enforcement point that can disagree with the database; cross-tenant Shares would need the service to bypass tenant isolation on its say-so; revocation becomes a dual write with a consistency window; authorization history lasts only the garbage-collection window; a Go container with its own database, migrations, and default telemetry in every boundary image; no government or FedRAMP evidence.
- **OpenFGA, Ory Keto, Permify, Cerbos, Oso** — rejected for the same structure, plus weaker consistency, copyleft, or infrastructure incompatible with a single image.
- **A homegrown relationship engine in Postgres** — rejected as a general engine: visibility here is a small Project set, a small Share exception set, and columnar Attribute scoping; none needs a reverse-lookup engine. Its useful idea, a set-producing function evaluated once per statement, is adopted.

## Consequences

- One auditor statement for visibility: policies on these tables, keyed by these settings, tested by this suite.
- Authorization history is reconstructible from the interval columns on grants, edges, and Shares, like data history.
- No reverse index beyond the Organization tree. "Who could act on this Requirement" is answered by the evaluation.
- Roll-ups across ownership edges are a recursive query inside the Organization-set function when Phase 2 needs them.
- Revisit if cross-deployment federation, per-Record sharing to thousands of recipients, or a customer requirement for a standalone policy service appears. Tuples are derivable from existing tables if that day comes.
