# ADR 0008: Row visibility is enforced in Postgres row-level security; no external authorization service

**Status:** Accepted 2026-10-09. Restructured 2026-10-13: the session settings, functions, and Share tables moved to [tenancy and authorization](../tenancy-and-authorization.md) and the [data model](../data-model.md); the service now checks permission rules beside grants, and the oracle runs on every pull request.

## Context

Row visibility depends on an Organization tree with two edge kinds, Projects, Roles granted Organization-wide or per Project, and per-Case Shares scoped to Requirements and Attributes. Every surface must answer "which rows" identically, and auditors must be told where enforcement happens. A boundary install runs the product's own images on the services its profile allows ([ADR 0006](0006-ports-and-adapters-deployment-profiles.md)) and calls nothing that profile does not list ([ADR 0005](0005-agency-boundary-delivery.md)). Evidence: [authorization research](../research/authorization.md).

## Decision

### 1. Three enforcement points

- **Row visibility**: the database, through row-level security (section 2).
- **Operation permission**: the service, against the caller's grants, whose sources [Tenancy and authorization](../tenancy-and-authorization.md), Permissions and Roles, lists. For a command, the engine's authority check is that enforcement ([DECISIONS.md](../../DECISIONS.md), the entry on operation permission being enforced where the spec places it). Permission rules ([ADR 0017](0017-people-and-agents-decide.md), section 9), which decide whether an act through the assistant or an outside client, or by an Agent, runs, waits as a Draft for a person, or is refused, are also checked in the service.
- **Eligibility, authority, and separation of duties**: the engine, inside the command's one transaction under the Case row lock ([ADR 0002](0002-pure-engine-verification-on-save.md), section 9), so separation of duties binds each decision when it is made ([ADR 0002](0002-pure-engine-verification-on-save.md), section 6).

No external authorization service runs beside them.

### 2. Row visibility is row-level security

Row visibility for every surface is enforced in the database by row-level security, keyed by the session settings that [Tenancy and authorization](../tenancy-and-authorization.md), Row-level security, names. Set-producing functions derive the visible Organizations, Projects, and shared Cases from the grant tables in the same snapshot as the data, and each is evaluated once per statement. Their number, names, and form are that specification's, and the tables a Share's scope is joined through are the [data model](../data-model.md)'s, Collaboration and access.

### 3. A Share recipient writes under the owner's session

A Share recipient never writes under their own session. The service checks the Share's scope and eligibility, then runs the command under the owning Organization's session, with the recipient recorded as the Actor.

### 4. The SpiceDB schema is a test oracle

The visibility rules are also written as a SpiceDB schema, with the isolation rules as assertions over a smaller fixture ([`docs/research/authz/`](../research/authz/README.md)). It is a test oracle: CI runs it on every pull request, beside the row-level security suite ([CLAUDE.md](../../CLAUDE.md), Tests), and every rule asserted there must hold in SQL ([Tenancy and authorization](../tenancy-and-authorization.md), Monitoring isolation test). It has no runtime role.

## Alternatives considered

- **SpiceDB as a service**, rejected: a second enforcement point that can disagree with the database; cross-tenant Shares would need the service to bypass tenant isolation on its say-so; revocation becomes a dual write with a consistency window; authorization history lasts only the garbage-collection window; a Go container with its own database, migrations, and default telemetry in every boundary image; no government or FedRAMP evidence.
- **OpenFGA, Ory Keto, Permify, Cerbos, Oso**, rejected for the same structure, plus weaker consistency, copyleft, or infrastructure incompatible with the one API image ([ADR 0004](0004-modular-monolith-on-postgres.md)).
- **A homegrown relationship engine in Postgres**, rejected as a general engine: visibility here is a small Project set, a small Share exception set, and columnar Attribute scoping; none needs a reverse-lookup engine. Its useful idea, a set-producing function evaluated once per statement, is adopted (section 2).

## Consequences

- With one enforcement point for rows, the web app, REST, MCP, and `query-sql` cannot disagree on which rows, and auditors get one statement for visibility: policies on these tables, keyed by these settings, tested by this suite.
- Authorization history is reconstructible from the interval columns on grants, edges, and Shares, like data history ([ADR 0001](0001-dual-sources-of-truth.md)).
- No reverse index beyond the Organization tree. "Who could act on this Requirement" is answered by the evaluation ([ADR 0002](0002-pure-engine-verification-on-save.md), section 3).
- Revisit if cross-deployment federation, per-Record sharing to thousands of recipients, or a customer requirement for a standalone policy service appears. Tuples are derivable from existing tables.
