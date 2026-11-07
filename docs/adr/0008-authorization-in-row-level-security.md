# ADR 0008: Row visibility is enforced in Postgres row-level security; no external authorization service

## Context

Row visibility depends on an Organization tree with two edge kinds, Projects, Roles granted Organization-wide or per Project, and per-Case Shares scoped to Requirements and Attributes. Every surface must answer "which rows" identically, and auditors must be told where enforcement happens. A boundary install runs the product's own images on the services its profile allows ([ADR 0006](0006-ports-and-adapters-deployment-profiles.md)) and calls nothing that profile does not list ([ADR 0005](0005-agency-boundary-delivery.md)). Evidence: [authorization research](../research/authorization.md).

## Decision

### 1. Three enforcement points

- **Row visibility**: the database, through row-level security (section 2).
- **Operation permission**: the service, against the caller's grants, whose sources [Tenancy and authorization](../tenancy-and-authorization.md), Permissions and Roles, lists. For a command, the engine's authority check is that enforcement ([DECISIONS.md](../../DECISIONS.md), the entry on operation permission being enforced where the spec places it). Permission rules ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 9), which decide whether an act through the assistant or an outside client, or by an Agent, runs, waits as a Draft for a person, or is refused, are also checked in the service. Each read and write names where its check happens, and the type of its implementation refuses one that names none: the registry, in the input's Project or across the Organization; the handler, which learns the Project from the row it loads; or nowhere, for an operation on the caller's own rows that declares no permission, which row-level security confines. A write that declares no permission names the handler or the caller's own rows, never the registry, which would check nothing. A handler that must decide records its decision (`require`, `requireOn`, `holds`, `holdsAnywhere`, `owns`), and the registry refuses, with a 500 that rolls the transaction back, one that recorded none, as Pundit's `verify_authorized` does. This proves a decision ran, not that it guarded the row written: that stays with each operation's refusal tests and row-level security. `holds` is for a decision, never for display. The check covers the transaction only: what an operation's `prepare` does before it, and a port called in the handler, are not undone.
- **Eligibility, authority, and separation of duties**: the engine, inside the command's one transaction under the Case row lock ([ADR 0002](0002-pure-engine-verification-on-save.md), section 9), so separation of duties binds each decision when it is made ([ADR 0002](0002-pure-engine-verification-on-save.md), section 6).

The database also refuses, as defence in depth beside the service's check, a write that confers or changes authority, rebinds an identity, or changes an Organization-wide setting, without the permission the service checks: a Role, a Role grant, a member's sign-in identity and status, an actor grant, an External Participant's address, a chat workspace, the Organization's settings, name, and join domains, an App's Installation, and a Project's creation, name, archive, and case numbering ([Tenancy and authorization](../tenancy-and-authorization.md), Permissions and Roles). For a Role, a Role grant (its revocation), an actor grant, an External Participant's address, a chat workspace, the Organization's settings, and the Organization's name, join domains, and Installations, the permission sits in the update policy's WITH CHECK, with its USING at the row's Organization, so a refused change raises an error instead of matching no row (section 2), and the service answers it as not permitted; a Project's rename, archive and case numbering are a trigger, since the rule depends on which column changes, and raise too. A webhook's update keeps the permission in USING: an UPDATE reads its rows through the select policy too, which is the same condition, so a change by someone who may not make it finds no webhook either way (owner, 2026-11-07).

No external authorization service runs beside them.

### 2. Row visibility is row-level security

Row visibility for every surface is enforced in the database by row-level security, keyed by the session settings that [Tenancy and authorization](../tenancy-and-authorization.md), Row-level security, names. Set-producing functions derive the visible Organizations, Projects, and shared Cases from the grant tables in the same snapshot as the data, and each is evaluated once per statement. Their number, names, and form are that specification's, and the tables a Share's scope is joined through are the [data model](../data-model.md)'s, Collaboration and access.

An UPDATE policy's USING clause also filters the rows a `SELECT ... FOR UPDATE`, `FOR NO KEY UPDATE`, `FOR SHARE`, or `FOR KEY SHARE` locks ([PostgreSQL, CREATE POLICY](https://www.postgresql.org/docs/current/sql-createpolicy.html), Policies Applied by Command Type), so a row the caller may read but not change is not locked either: it disappears from the read, with no error. On any table the service locks as the caller, the UPDATE policy's USING therefore stays at row visibility, and a rule that depends on the caller's permission or on which column changes is a `BEFORE UPDATE` trigger comparing `OLD` and `NEW`, declared in `packages/db/sql/guards.sql` and attached in `packages/db/src/triggers.ts`, beside the rendered policies (DECISIONS.md, the entry on migrations).

### 3. A Share recipient writes under the owner's session

A Share recipient never writes under their own session. The service checks the Share's scope and eligibility, then runs the command under the owning Organization's session, with the recipient recorded as the Actor.

### 4. The test oracle is `packages/db/src/testing/oracle.ts`

The visibility rules are written a second time, in TypeScript, as the test oracle (`packages/db/src/testing/oracle.ts`): for every table and every fixture session, the row-level security suite compares what the database shows with what the oracle says it should ([CLAUDE.md](../../CLAUDE.md), Tests). It has no runtime role.

Amended 2026-10-22 (quality sweep, db T:D-2): the rules were first also written as a SpiceDB schema with assertions over a smaller fixture, which CI checked against itself. Nothing connected it to Postgres, it had fallen behind the rules (no Drafts, Meetings, transcripts, notes, webhooks, conversations, or legal holds), and the oracle above already compares a second statement of the rules with the database, so the schema and its CI job were retired. It stays in git history ([research](../research/authorization.md)). A relationship model is weighed again on its own merits when Phase 2 Shares and Organization edges arrive.

## Alternatives considered

- **SpiceDB as a service**, rejected: a second enforcement point that can disagree with the database; cross-tenant Shares would need the service to bypass tenant isolation on its say-so; revocation becomes a dual write with a consistency window; authorization history lasts only the garbage-collection window; a Go container with its own database, migrations, and default telemetry in every boundary image; no government or FedRAMP evidence.
- **OpenFGA, Ory Keto, Permify, Cerbos, Oso**, rejected for the same structure, plus weaker consistency, copyleft, or infrastructure incompatible with the one API image ([ADR 0004](0004-modular-monolith-on-postgres.md)).
- **A homegrown relationship engine in Postgres**, rejected as a general engine: visibility here is a small Project set, a small Share exception set, and columnar Attribute scoping; none needs a reverse-lookup engine. Its useful idea, a set-producing function evaluated once per statement, is adopted (section 2).

## Consequences

- With one enforcement point for rows, the web app, REST, MCP, and `query-sql` cannot disagree on which rows, and auditors get one statement for visibility: policies on these tables, keyed by these settings, tested by this suite.
- Authorization history is reconstructible from the interval columns on grants, edges, and Shares, like data history ([ADR 0001](0001-dual-sources-of-truth.md)).
- No reverse index beyond the Organization tree. "Who could act on this Requirement" is answered by the evaluation ([ADR 0002](0002-pure-engine-verification-on-save.md), section 3).
- Revisit if cross-deployment federation, per-Record sharing to thousands of recipients, or a customer requirement for a standalone policy service appears. Tuples are derivable from existing tables.
