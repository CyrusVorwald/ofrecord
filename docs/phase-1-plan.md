# Phase 1 plan

**Purpose.** The order of work inside Phase 1 ("Core: usable by one organization"), what each work package delivers, and which test proves each acceptance criterion from the brief. Phase 1 is done when every row in the acceptance table passes.

## Work packages, in order

Each package is planned, built, and reviewed as a unit. A package is not started until the one before it has its tests passing, except where marked parallel.

| # | Package | Delivers | Specified by |
|---|---|---|---|
| 1 | Repo scaffold | pnpm workspace; packages `engine`, `ports`, `adapters/*`, `db`, `service`, `api`, `web`, `email`; lint including the banned-word rule; CI with license and tree checks; `CLAUDE.md` | [CLAUDE.md](../CLAUDE.md), ADR 0004, ADR 0007 |
| 2 | Schema | Drizzle definitions for every Phase 1 table; migrations; roles `ofrecord_app`, `ofrecord_sql`, owner; grants; RLS policies; schema test suite including the immutability block | [Data model](data-model.md), [Tenancy](tenancy-and-authorization.md), [Security](security.md) |
| 3 | Engine | `ProcessDefinition` zod schema; compiler; `fire`, `escalate`, `compensate`; `verify` with the full findings catalog; message templates with banned-word tests; the purchase-request bypass fixture as the first test | [Process definition](process-definition.md), ADR 0002 |
| 4 | Ports and dev adapters | Identity (OIDC via Keycloak), email out (Mailpit), storage (local), KMS (local), clock; profile loader | [Deployment profiles](deployment-profiles.md), ADR 0006 |
| 5 | Service layer and registry | Operation registry; Organization, Project, Actor, Member, Role, Object, Record, Attribute value, Process, Case, Assignment, Form, Evidence, Policy, Decision, Comment, View services; transaction discipline for firings; projections (`case_stages`, `decisions`, `events`); job queue | [API surface](api-surface.md), [Data model](data-model.md) |
| 6 | REST API and OpenAPI | Router emitted from the registry; OpenAPI 3.1 document; envelopes, idempotency, pagination, errors; `get-changes` and SSE; API test suite | [API surface](api-surface.md) |
| 7 | Email approve flow | Notification templates; magic links; server-rendered landing page; click-to-approve on a phone; Mailpit end-to-end test | [Product principles](product-principles.md), [Security](security.md) |
| 8 | Audit package | JSON bundle from the two stores; CSV; PDF via playwright-core in a worker; determinism test; banned-word check over output | [Audit package](audit-package.md) |
| 9 | Web app: Cases and Assignments | TanStack Start shell; Case list with Views; Case page with Stages, history, Evidence; Assignment completion with honest pending state; command palette | [Product principles](product-principles.md) |
| 10 | Web app: Process editor | Step table editor; live verification report via `check-process`; diagram render; save with refusal on blocking findings; version list | [Process definition](process-definition.md) |
| 11 | Web app: Objects, Records, Forms, Policies | Attribute editor; Record pages with history; Form editor; Policy versions | [Data model](data-model.md) |
| 12 | Purchase request template | Process definition, Forms, Policies with real citations, sample Audit package, verification report; `enable-template` | Brief section 5 |
| 13 | SSO | OIDC adapter against a real IdP (Entra ID or Okta test tenant) through the identity port; JIT provisioning from claims | [Deployment profiles](deployment-profiles.md), ADR 0006 |

Packages 3 and 4 may run in parallel with 2. Packages 9 through 11 may run in parallel with each other once 6 is done.

## Acceptance criteria and their tests

Criteria are numbered in the order they appear in brief section 7. Criteria 7 through 12 belong to Phases 2 and 3 and are listed so Phase 1 does not preclude them.

| # | Criterion (abridged) | Phase | Test | Spec |
|---|---|---|---|---|
| 1 | Admin defines parallel reviews, separation of duties, a mandatory Step; the report flags a version where the mandatory Step can be bypassed | 1 | Engine: purchase-request fixture yields `mandatory-bypass` with the expected path. Web: Playwright test builds the same Process in the editor and asserts the sentence appears | Process definition Part C |
| 2 | Every completed Step produces a Decision with Actor, Evidence, Policy version; the Audit package reproduces the full history | 1 | Service: complete a Case end to end; assert `decisions` rows; generate package; assert every history entry, Evidence item, and Policy version appears in JSON and PDF text | Audit package |
| 3 | Approver completes an Assignment from an email on a phone without logging in | 1 | E2E: Mailpit captures the email; follow the magic link in a 390px viewport with JavaScript disabled; POST the Outcome; assert the firing and `channel = email` | Product principles, Security |
| 4 | Changing an Attribute value never destroys the previous value; history is queryable via API | 1 | API: `update-record` twice; `get-record-history` returns both rows with correct intervals; `as_of` between them returns the first | Data model |
| 5 | Process version change does not affect in-flight Cases until migrated; migration is in history | 1 | Service: start Case on v1, save v2, assert Case still on v1 and fires under v1 rules; `migrate-case`; assert `migrated` entry and v2 rules apply | Process definition Part D |
| 6 | App role cannot UPDATE or DELETE the firing log | 1 | Schema suite immutability block | Security |
| 7 | Through MCP, an Agent token cannot complete a decision Step; a human via MCP produces a firing naming human and client | 2 | API test against the tier-4 endpoint with an API token (403) and with an OAuth session (firing has `channel = mcp:<client>`) | API surface |
| 8 | `draft-process` on a bypassable mandatory review returns a flagged definition | 3 | `draft-process` fixture | Process definition |
| 9 | Monitoring parent sees nothing unshared via UI, API, MCP, SQL; ownership parent sees per Role | 2 | RLS suite steps 1–7 in Tenancy | Tenancy |
| 10 | `as_of` report is deterministic and reflects Policy versions in force | 2–3 | `run-report` twice with the same `as_of`; byte-equal | Audit package (determinism rules) |
| 11 | Submission cannot be sent without completing its Process; approval in history | 3 | Submission fixture | Later |
| 12 | Importing a tracker produces a runnable Process and closed Cases queryable `as_of` | 3 | `import-tracker` fixture | Later |
| 13 | No user-facing string, API field, or doc page contains the banned words | 1 | Lint over UI strings, registry descriptions, OpenAPI output, docs outside marked internal sections, PDF text layer | Glossary |

Phase 1 additionally requires, from Phase 1 packages: the `channel` on every firing (from 7 onward), the shared registry emitting REST and OpenAPI (so MCP in Phase 2 is a second emitter, not a rewrite), and the `get-changes` cursor (ADR 0003).

## What Phase 1 does not include

External Participants and the portal; Case mailboxes; Organization tree, edges, Shares, roll-ups; Webhooks; MCP endpoint; SCIM; Automations, Agents, Runs, the model gateway, the Knowledge base; Reports, `run-report`, `query-sql`, Submissions, Schedules; `draft-*` and `import-tracker`; templates 2 through 7; boundary profiles beyond the profile loader and dev adapters.

Tables for these are named in the data model as reserved so Phase 1 migrations do not block them, but no code is written for them.

## Definition of done for Phase 1

- Every Phase 1 row in the acceptance table is green in CI.
- A new Organization can enable the purchase request template, submit a request from the web app, receive the emails, approve from a phone, and download the Audit package, with no engineer involved.
- `DECISIONS.md` records every choice made where the docs were silent.

## Related

- All documents in [docs/README.md](README.md)
