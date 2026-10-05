# Phase 1 plan

Phase 1 is done when every Phase 1 row in the acceptance table passes and a new Organization can enable the purchase request template, submit a request, approve it from a phone, and download the Audit package without an engineer.

## Work packages

Packages 1–8 satisfy the acceptance criteria. Packages 9–15 make the result usable by one organization.

| # | Package | Delivers |
|---|---|---|
| 1 | Scaffold | pnpm workspace with Turborepo: `apps/web` (TanStack Start, shadcn), `apps/api` (Hono, one production process), `packages/engine`, `ports`, `adapters/*`, `db`, `service`, `schemas`, `ui`, `typescript-config`; Biome; `turbo boundaries` tags for the package layering; banned-word, license, and tree-size scripts; Vitest and Playwright (phone, JavaScript disabled); CI with Postgres and the authorization oracle; the client state modules |
| 2 | Schema | Drizzle definitions for Phase 1 tables; roles and grants; RLS policies with `visible_organization_ids()` and `visible_project_ids()`; schema suite with the immutability test and `EXPLAIN` assertions that policies never evaluate per row |
| 3 | Engine | Phase 1 definition schema; tests; `evaluate` with Stages; command handlers with `preview`; `verify` with every Phase 1 finding and its sentence; the purchase-request bypass fixture first |
| 4 | Ports and dev adapters | port interfaces with contract suites; `adapters/oidc` (Keycloak in dev); `adapters/local`: email (Mailpit), storage (local, signed URLs), KMS (local key, secrets), document source (local folder); profile loader over a JSON profile file with the system clock; Keycloak and Mailpit in compose and CI |
| 5 | Service and registry | operation contracts in `packages/schemas`, implemented by the service with handlers; services for every Phase 1 entity including Documents; the command transaction under the Case row lock; projections with their rebuild; stored idempotency responses; the job queue and worker with the deadline job; the service test harness; `get-rendition`, the Audit package operations, rendition extraction, stale marking, and upload cleanup stay in package 8 |
| 6 | REST and OpenAPI | router and document from the registry; envelopes, idempotency, pagination, errors; the server-sent event stream that invalidates client caches |
| 7 | Email approve flow | notification templates; magic links; server-rendered landing page; Mailpit end-to-end test at phone width with JavaScript disabled |
| 8 | Documents and Audit package | document types, Versions with processing states and source provenance, text Renditions in a worker; the Audit package ZIP with JSON, CSV, and PDF; determinism test; the Evidence upload form on the emailed page |
| 9 | Web: Cases and Assignments | Case list with Views; Case page with Stages, Requirements, Milestones, explanations, history, Evidence; deciding with pending state shown until the server confirms; Evidence documents opened in the page, PDFs in our own viewer on EmbedPDF (PDFium in WebAssembly), with office formats waiting for office-to-PDF conversion; the design system: tokens defined once, a server stylesheet built from them for the sign-in and emailed pages, and the emailed notices in one layout styled from the tokens resolved to hex and held to `theme.css` by test, each kind's subject, text, and HTML committed as snapshots; starting a Case from its intake Form, adding Evidence by upload, the Audit package action, and the command palette. In three parts: 9a the server reads the web needs; 9b the design system and email; 9c the web client |
| 10 | Web: Process editor | Requirement, Stage, and Milestone tables; live report via `check-process`; save refused on blocking findings; versions |
| 11 | Web: Objects, Records, Forms, Policies | follows the first customer, but for adding or renaming a field on an existing Object, which is Phase 1; then the Attribute editor, Record pages with history, Form and Policy versions |
| 12 | Purchase request template | definition, Forms, Policies with real citations, Roles, sample package, report; `enable-template` |
| 13 | SSO | OIDC adapter against a real IdP; provisioning from claims |
| 14 | Web: Comments and route commands | Comments on a Case; waive, add or remove a Requirement, reassign, close, and migrate, each with its preview |
| 15 | Organization setup | Creating, renaming, and archiving a Project; inviting and removing Members, and granting and revoking Roles, by an organization administrator or a project administrator in their Project; `project.cases.read_all` and the ownership predicate in row-level security, so a requester reads their own Cases; `add-evidence` toward a Requirement narrowed to the person it is asked of and holders of `project.route`; `list-templates` saying what a Project has enabled; the web page that enables a template and shows its verification report; the invitation email; the web settings area for Projects, Members, and Role grants, with a Playwright scenario that invites, grants, and archives |

Four small changes stood on their own and are done: the ISO 4217 minor-unit table in `packages/schemas` with its test, which limits an amount's decimal places and shows them; a sign-in that found no Member retried with `prompt=login`, since a browser already signed in to the identity provider as someone else repeats the same silent sign-on; and case search reading a title stored on the case, kept by the start and the record change path, instead of building each title with a subquery per row. A trigram index was planned for it and left out, since row-level security keeps `ILIKE` from using one. The retention default per profile waits on its purge (roadmap Phase 3): the dev profile keeps everything, which is what the product does.

Two follow-ups to package 10 wait outside Phase 1. A read-only diagram of a version and of a case's path, laid out automatically (xyflow with elkjs), waits because the stack and its sentences already say what the diagram would draw, and it adds two runtime imports for a view. A sample case run through a draft (`simulate-process`), as GitHub's evaluate mode runs a rule set before it is enforced, waits because the report already proves what criterion 1 asks, and a run needs a form of its own for the sample's values and decisions.

3 and 4 may run alongside 2. 9–11 may run in parallel after 6, and 14 follows 9. 15 follows 12, and the Phase 1 exit waits on it.

## After the consolidation

The line-by-line consolidation (October 2026) left these for the architecture pass, each with the pattern that answers it.

1. Stored history details carry no schema version, so no stored shape may ever change; version them and upcast old ones on read (event versioning, as Greg Young describes it).
2. Each operation's declared errors are kept by hand and drifted from the engine's refusals in four packages; generate them from the engine's refusal union (an exhaustive error table).
3. Canonical JSON is written three times (idempotency, the Audit package, value comparison); use one RFC 8785 implementation.
4. The engine's sentences build plurals by hand; render them through ICU MessageFormat with CLDR plural rules.
5. `packages/service` is one 32,000-line package; give each area a public interface and enforce it (a modular monolith's module boundaries, as packwerk does).
6. Grants, the frozen-column trigger arguments, and the row-level security policies repeat each table's columns; generate all three from one table declaration.
7. Service and API tests share one database and isolate by random organization slugs, which let order-coupled tests in; give each test file its own database cloned from a migrated template.
8. Redirect targets are sanitised strings, which let an open redirect return once; map them to an allow-list of known routes (the OWASP redirect pattern).
9. The browser tests trust a health check on a port, which an orphaned server answered; supervise test servers by process, on ephemeral ports.
10. The Views cache is patched by hand after writes; rely on the server's invalidation events alone.

Also waiting: the dynamic review (every registry operation as each role, every screen at 1440 and 390 px in both modes, keyboard only, with axe) did not run; five findings stayed plausible (a wall-clock bound in `text.test.ts`, process versions chosen by process in a multi-case Audit package, no direct test of `toLiteral`, `grantRole` on an empty grant list, and the Views cache patches); and emailed notices still list the fact that repeats a case's title, which the case page and both emailed pages now drop.

## Acceptance criteria

| # | Criterion | Phase | Test |
|---|---|---|---|
| 1 | A non-technical admin defines parallel reviews, a separation-of-duties rule, and a mandatory Requirement; the report flags a version where a final Milestone does not require it | 1 | engine fixture yields `mandatory-bypass`; browser test builds the same Process in the editor and sees the sentence |
| 2 | Every Decision records Actor, authority, Evidence, and Policy version; the Audit package reproduces the full history including a Requirement added mid-Case and a reconfirmation after a new Document Version | 1 | run a Case end to end with an added Requirement and a new Version bound over a cited one; assert `decisions` rows; generate the package; assert every history entry, Evidence item, and Policy version appears in JSON and PDF text |
| 3 | An approver decides from an email on a phone without logging in | 1 | Mailpit captures the email; follow the link at 390 px with JavaScript disabled; post the Outcome; assert the history entry and `channel = email`. Setup goes through the REST API with Keycloak sign-in; each run carries its own marker, so the shared inbox is never cleared |
| 4 | Changing an Attribute value never destroys the previous value; history is queryable via API | 1 | `update-record` twice; `get-record-history` returns both intervals; `as_of` between them returns the first |
| 5 | A Process version change does not affect in-flight Cases until migrated; migration appears in history with its preview | 1 | start on v1, save v2 adding a Requirement, assert v1 still governs; preview then migrate; assert the `migrate_case` entry and the new Requirement open |
| 6 | The app role cannot UPDATE or DELETE the case history | 1 | schema suite immutability test |
| 7 | Through MCP, an API token cannot decide a review or approval; a human via MCP produces a history entry naming both | 2 | API token receives 403; OAuth session entry has `channel = mcp:<client>` |
| 8 | `draft-process` on a bypassable mandatory review returns a flagged definition | 3 | |
| 9 | A monitoring parent sees nothing unshared via UI, API, MCP, or SQL; an ownership parent sees per Role | 2 | monitoring isolation test through SQL and against the SpiceDB oracle in `docs/research/authz/` |
| 10 | An `as_of` report is deterministic and reflects Policy versions in force | 2 | run twice; byte-equal |
| 11 | A Filing cannot be sent without completing its Process | 3 | |
| 12 | Importing a tracker produces a runnable Process and closed Cases queryable `as_of` | 3 | |
| 13 | No user-facing string, API field, or generated document uses a word the glossary bans | 1 | `pnpm banned-words` over the literals every such string begins as and the property names in `packages/schemas`, with its match proved by `pnpm lint-selftest` |
| Exit | A new Organization enables the purchase request template, submits a request, approves it from a phone, and downloads the Audit package without an engineer | 1 | `apps/web/e2e/phase-1-exit.spec.ts`, one walk on a fresh Organization chaining what the other browser tests prove apart: the operator's `create-organization` and the Admin's invitation email; New project from the first screen; enabling the template with its verification report; inviting the requester, reviewer, and approver with their Roles; the intake Form and the two documents; Finance decided in the web and Legal through the REST API; Approval from the emailed link at 390 px with JavaScript disabled; the Audit package generated from the History tab, its JSON holding the four Decisions and the two Documents |

## Not in Phase 1

Everything the schema marks 2 or 3: rule tables, applicability composition, intervals and dates, offices and office authority, delegation, vetoes and override, Conditions, `partyAttribute` and table assignment, `plannableBy`, `strict`, `requires.forms`, `reference` Evidence. Also: External Participants and the portal; Case mailboxes; Organization edges, Shares, roll-ups; Webhooks; MCP; API tokens; claim; `reopen-case`; Graph, Drive, and Box adapters; multi-Case audit packages and file inclusion; Automations, Agents, Runs, model gateway, Knowledge base; Reports, `query-sql`, Filings; drafting and import; diagrams; templates 2–7; boundary profiles beyond the loader and dev adapters. Assisted submission is a slice of its own that follows package 12 ([Assisted submission](assisted-submission.md), [Roadmap](roadmap.md)); it adds nothing to Phase 1 and none of its rows, marked A, is a Phase 1 criterion.
