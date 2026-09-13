# OfRecord

A system of record for reviews and approvals. The test for every feature: does this help an organization run a review-and-approval process that an auditor will accept? Usability is the product; auditability is the substrate.

## Read first

- `docs/README.md` indexes the specifications. The glossary, data model, process definition, tenancy, audit package, and API surface documents are authoritative; code is written from them, and when they disagree with code the document is corrected first, then the code.
- `docs/adr/` holds accepted architecture decisions. Do not re-argue them; if one must change, write a superseding ADR.
- `DECISIONS.md` is the running journal of choices made where the brief and docs were silent. `OPEN_QUESTIONS.md` holds questions only the product owner can answer. Never block on an open question: make the reversible choice, record it, continue.

## Working loop

Plan, build, review. Every work package in `docs/phase-1-plan.md` starts with a plan that names the spec sections it implements and the tests that will prove it, is built with its tests, and is reviewed against the spec before merge. Small packages; no long-lived branches.

Commit only when asked. Commit messages are imperative and short. Never commit `docs/adr/README.md` changes unless the owner asks.

## Layout

```
packages/
  engine/      pure; zero runtime deps; no I/O. ProcessDefinition, compile, fire, verify.
  ports/       interfaces the core needs: identity, email, storage, kms, model, clock.
  adapters/    one package per provider; implements a port; never imported by core.
  db/          Drizzle schema, migrations, roles and grants, RLS policies, schema tests.
  service/     the operation registry and services; owns transactions and projections.
  api/         REST router and OpenAPI emitted from the registry; SSE; MCP (Phase 2).
  email/       templates and server-rendered approval pages (no client JavaScript).
  web/         TanStack Start app.
```

Boundaries are enforced with lint: `engine` imports nothing; `ports` imports only types; `service` imports `engine`, `ports`, `db`; `adapters/*` import `ports`; nothing imports `adapters/*` except the profile loader.

## Rules that lint enforces

- **Banned words.** `Petri`, `place`, `transition`, `token`, `marking`, `workflow net`, `guard`, `firing` never appear in UI strings, registry descriptions, OpenAPI output, error messages, or docs outside sections marked **internal**. The list lives in `docs/glossary.md`. (Variable names in code are fine; strings are not.)
- **Dependencies.** Importing a runtime package requires one of the four reasons in ADR 0007 and a DECISIONS.md line. MIT, Apache-2.0, or BSD only. Pin versions.
- **Write classes.** Every write is classified soft or firing (ADR 0003). Firings go through the engine inside one serializable transaction and are never optimistic.
- **Tenancy columns.** Every new table carries `organization_id` and, if Project-owned, `project_id`, with an RLS policy and a test in the RLS suite.
- **Append-only tables** get `REVOKE UPDATE, DELETE` for `ofrecord_app` and a line in the schema test's immutability block.

## Tests

- Engine: unit tests with fixtures per verification finding, each asserting the rendered sentence.
- Schema: connects as `ofrecord_app` and `ofrecord_sql`; asserts grants and RLS on every table.
- Service and API: integration against a real Postgres in CI; every registry operation has at least one test.
- E2E: Playwright for the web app; the email approve flow runs with JavaScript disabled at phone width.
- Determinism: the Audit package and `as_of` reads are generated twice and diffed.

Run everything with `pnpm test`. Do not mark a package done with failing or skipped tests.

## Conventions

- TypeScript strict, ESM, Node LTS. zod for every schema; Drizzle for the database.
- Plain-language strings for anything a user reads; no codes in messages.
- UUIDv7 ids, `timestamptz` UTC, `created_by_actor_id` on every table.
- No em-dashes in user-facing text. Short sentences.
