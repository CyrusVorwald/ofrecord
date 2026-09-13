# OfRecord

A system of record for reviews and approvals. The test for every feature: does it help an organization run a review-and-approval process an auditor will accept? Usability is the product; auditability is the substrate.

## Read first

`docs/README.md` indexes the specifications. They are authoritative over code: when they disagree, fix the document first. `docs/adr/` holds accepted architecture decisions; change one by writing a superseding ADR. `DECISIONS.md` records choices not covered by a spec or ADR. `OPEN_QUESTIONS.md` holds questions only the product owner can answer; make the reversible choice and continue.

## Working loop

Plan, build, review. Each work package in `docs/phase-1-plan.md` starts with a plan naming the spec sections it implements and the tests that prove it, is built with its tests, and is reviewed against the spec before merge. Commit only when asked.

## Layout

```
packages/
  engine/      pure; no I/O; depends only on zod. Definition, evaluate, commands with preview, verify.
  ports/       interfaces: identity, email, storage, kms, model, clock.
  adapters/    one package per provider; never imported by core.
  db/          Drizzle schema, migrations, roles, grants, RLS, schema tests.
  service/     operation registry and services; owns transactions and projections.
  api/         REST router and OpenAPI from the registry; SSE; MCP (Phase 2).
  email/       templates and server-rendered approval pages.
  web/         TanStack Start app.
```

Lint enforces: `engine` imports only zod; `ports` imports only types; `service` imports `engine`, `ports`, `db`; `adapters/*` import `ports`; only the profile loader imports adapters.

## Rules lint enforces

- Banned engine words (list in `docs/glossary.md`) never appear in UI strings, registry descriptions, OpenAPI output, error messages, or generated documents.
- Every runtime import cites one of the four reasons in ADR 0007 in `DECISIONS.md`. MIT, Apache-2.0, or BSD only. Pinned.
- Every write is classified soft or command. Commands go through the engine under the Case row lock and are never optimistic.
- Every new table carries `organization_id` (and `project_id` if Project-owned), an RLS policy, and an RLS test.
- Append-only tables get `REVOKE UPDATE, DELETE` for `ofrecord_app` and a line in the immutability test.

## Tests

Engine: a fixture per finding asserting the rendered sentence. Schema: connects as each role and asserts grants and RLS on every table. Service and API: real Postgres in CI; every registry operation has a test. Browser: the email approve flow runs with JavaScript disabled at phone width. Determinism: Audit package and `as_of` reads generated twice and diffed. `pnpm test` runs everything; nothing is done with failing or skipped tests.

## Conventions

TypeScript strict, ESM, Node LTS; zod for schemas; Drizzle for the database. UUIDv7 ids, `timestamptz` UTC, `created_by_actor_id` on every table. Plain-language user-facing strings, short sentences, no em-dashes.
