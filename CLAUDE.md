# OfRecord

Intent and reading order: `README.md`. Principles: `docs/product-principles.md`.

## Read first

`docs/README.md` indexes the specifications. They are authoritative over code: when they disagree, fix the document first. `docs/adr/` holds accepted architecture decisions, one current-state record per question; while OfRecord is pre-production, change one by editing it, not by a superseding record (`docs/adr/README.md`), and cite a record by its number now: `pnpm adr-citations` fails on a citation that does not resolve, and the index's Former numbers table decodes an older one. `DECISIONS.md` records choices not covered by a spec or ADR. `OPEN_QUESTIONS.md` holds questions only the product owner can answer; make the reversible choice and continue.

## Working loop

Plan, build, review. Each work package in a plan (`docs/phase-1-plan.md` and every later `docs/*-plan.md`) starts with a plan naming the spec sections it implements and the tests that prove it, is built with its tests, and is reviewed against the spec before merge. Commit only when asked.

## Layout

```
apps/
  web/         TanStack Start app, laid out and ruled by docs/client-architecture.md; shadcn components come from packages/ui.
  api/         Hono server. One production process: API, event stream, email pages, and the built web app. The profile loader here is the only place adapters are imported.
dev/           Keycloak realm import, the sample documents the local folder source lists, the demo's cases and subrecipients, the fixture model's answers, the evaluation sample, and the audit filings the local adapter reads.
packages/
  schemas/     zod definitions and the operation contracts (`src/contracts`); the single source for the router, OpenAPI, MCP, and client types.
  engine/      pure; no I/O; depends only on schemas. Definition, evaluate, commands with preview, verify.
  ports/       interfaces: identity, email, storage, kms, document source, document processing, PDF renderer, model, audit filings, chat, transcription, context sources, clock; contract suites in src/testing; and the helpers every adapter shares (`confidenceOf`, `vendorClient`, the one way an adapter calls a service outside the process, `heldToken`, `visibleText`), kept here because adapters may not import each other.
  adapters/*   implement ports; never imported by core. oidc serves every profile; chromium renders PDFs in every profile; local is the dev set; claude and jev are model providers the profile may name; endpoint fronts a typed-decision endpoint the deployment authorizes; teams draws approval cards in Microsoft Teams, or for a boundary opens OfRecord as a tab with Graph notices, reads Outlook mail threads and Teams messages through Graph as context, and serves the dev profile's local fake Teams with its Graph drafted from Microsoft's reference; slack draws them in Slack and serves the local fake Slack; speech holds the transcription adapters that call nothing (`fixture`, `device`, `platform`); google-stt relays capture to Speech-to-Text, and endpoint also fronts an agency's own speech service.
  db/          Drizzle schema, migrations, roles, grants, RLS, schema tests.
  service/     implements the operation contracts with handlers and services; owns transactions, projections, idempotency, the job queue, notifications and emailed links, and the read model of the emailed pages.
  ui/          shadcn components as shipped (README.md), the class recipes the server pages share (src/classes), and the design tokens (src/styles/theme.css). No product code.
  typescript-config/
```

Toolchain: Node 24, pnpm 11 (versions in the `pnpm-workspace.yaml` catalog), TypeScript 6, Turborepo, Vite, Biome, Vitest, Playwright, and Storybook for the web app's components (`pnpm --filter @ofrecord/web storybook` on port 6006). The API and the scripts in `tools/` run their TypeScript sources directly under Node; there is no server build step, and the shared tsconfig sets `erasableSyntaxOnly` so typecheck refuses syntax Node cannot strip (parameter properties, enums, namespaces).

`turbo boundaries` enforces the layering with allow-lists in `turbo.json` keyed by tags declared in each package's `turbo.json`: `engine` imports only `schemas`; `ports`, `schemas`, `db`, and `ui` import no workspace package; `typescript-config` is `config`, which every tag may import; `service` imports `engine`, `ports`, `db`, `schemas`; adapters import `ports`; `web` imports `schemas` and `ui`; `api` imports everything but `web`, and `ui` only at build time: its tests generate the server pages' stylesheet and recipe classes from `ui` into committed files under `apps/api/src/styles`, which the running API reads without importing `ui`. Within `api`, only `src/profile.ts` may import an adapter, and only tests, browser tests, stories and Storybook's configuration, and test support import a `testing/` or `fixtures/` directory, by a package name, a relative path, or the web app's `@/testing`; Biome enforces both (`noRestrictedImports` in `biome.json`).

## Rules lint enforces

- The product's nouns are the glossary's (`docs/glossary.md`), every sentence follows its "How the product writes" (lowercase common nouns, names as authored and unquoted, sentence-case headings), and the engine renders every sentence about a Case; `packages/engine/src/writing.test.ts` checks the engine's. A word the glossary bans never appears in UI strings, registry descriptions, API fields, error messages, or generated documents: each begins as a literal in the source, so two GritQL plugins in `pnpm check` (`tools/biome`) refuse it in the literals of every package's source and in the property names of `packages/schemas`.
- A relative import carries its `.ts` extension in `apps/api`, `tools`, and every package but `ui`, since Node runs those sources and bundler resolution would hide the missing extension (Biome `useImportExtensions`).
- Every runtime import cites one of the four reasons in ADR 0007 in `DECISIONS.md`. Licences from the list in `DECISIONS.md` (Values the ADRs rely on, ADR 0007) only, with its exceptions pinned per package, checked by `pnpm licenses:check`. Pinned in the catalog. `pnpm tree:report` fails on a production package added, removed, or swapped against the lists in `tools/tree-baseline.json`.
- An adapter or fake whose type implements a port with a contract suite runs that suite; `pnpm adapter-contracts` asks the type checker which do.
- Nothing unused stays, and duplication and complexity only fall: `pnpm knip` fails on an unused file, export, type, dependency, or catalog entry and on an unlisted or unresolved import; Biome's cognitive complexity limit is 15 and its import cycle rule follows type-only imports, the modules in a cycle today listed in one override until they are broken (warnings fail `pnpm check`), and `pnpm quality` fails a listed module that is in no cycle now, so the list only shrinks; `pnpm quality` fails on a duplicated block of 50 tokens and 5 lines missing from `tools/jscpd-baseline.json`, on a function a suppression comment of any form hides that `tools/quality-baseline.json` does not list or that scores higher than it records, on an override that turns the complexity rule off without a reason there, and on a `packages/ui` module nothing imports. A baseline is raised only in the commit that says why (`--accept-growth "<reason>"`).
- What the browser downloads only falls: `tools/check-client.ts` holds a load budget read from Vite's build manifest, each route's first load, any one chunk, and the PDF engine, at today's sizes with 365 KiB recorded as the goal. Until `apps/web` turns the manifest on, the build says the budget was not checked.
- Every GitHub action is pinned to a full commit SHA and the workflows pass `pnpm zizmor`.
- Every write is classified soft or command. Commands go through the engine under the Case row lock and are never optimistic.
- Every new table carries `organization_id` (and `project_id` if Project-owned), an RLS policy, and an RLS test.
- Append-only tables get `REVOKE UPDATE, DELETE` for `ofrecord_app` and a line in the immutability test.

## Tests

- Engine: each finding and refusal has a test that triggers it through `verify` or `run` and asserts its code, and a finding's level. A test whose subject is state asserts fields (status, waiting on, blocked by, code), or builds the expected refusal or finding with the factory that renders it. Each sentence template's wording, and each sentence a command composes, is pinned once, where it is rendered; a fixed string is never pinned against its own literal. `packages/engine/src/writing.test.ts` holds the sentences it renders to the writing rules.
- Schema: connects as each role and asserts grants and RLS on every table.
- Service and API: real Postgres in CI; every registry operation has a test. A test that needs a service reads its variable through `requireService` from `@ofrecord/ports/testing` (or the `DATABASE_URL` setup in `packages/db`), skips locally when it is unset, and fails in CI. Nothing is done with failing or skipped tests.
- Web: pure functions and hooks have Vitest unit tests, and a component's states are its stories, each a test that Vitest runs in Chromium with axe, a violation failing it (`vitest.config.ts` runs both projects, so `turbo run test` covers them).
- Browser: Playwright against the production process, in three projects: `desktop`, `phone` (390 px, JavaScript on), and `phone-no-js`, where the email approve flow alone runs with JavaScript disabled.
- Design system: the palette meets WCAG 2.2 AA in both modes and every recipe colour is a token (`packages/ui`). The server pages' generated stylesheet, classes, and icons equal a fresh build (`pnpm --filter @ofrecord/api render` regenerates them), and every page view uses only classes the stylesheet defines (so no palette colour), no style attribute, and no script, and its policy allows its one `<style>` by that element's hash. The notices take the tokens as hex from `packages/service/src/palette.ts`, held equal to `theme.css`, and each kind's subject, text, and HTML equal its committed snapshot (`pnpm --filter @ofrecord/service exec vitest run src/notifications/templates.test.ts -u` regenerates them).
- Client: the web build fails if the built client ships zod, contract text, or an address of another origin it does not name, or is over its load budget (`tools/check-client.ts`).
- Determinism: Audit package and `as_of` reads generated twice and diffed.
- Tools: each script in `tools` has its own test under `pnpm test:tools`, run against fixtures in a temporary repository. A third-party tool is tested only where this repository's configuration decides the outcome: Biome's overrides and plugins, knip's `includeEntryExports`, and jscpd's ignore list.
- Model adapters: what an adapter sends but the submitted state (its system text, schema, limits, or a vendor's translation) is held per adapter version by a SHA-256 of its key-sorted form in its `src/fingerprints.json`, which a test compares with what it sends (`expectFingerprint`). A change fails until the version is raised and its digest added, and a measured digest is never edited, since each version is what DECISIONS.md measured (ADR 0009, section 3). No snapshot holds it: `vitest -u` would rewrite one with the version unchanged.
- Vendor stand-ins: every fixture says whether it was recorded or drafted from documentation, and a vendor adapter with a live check replays its recorded exchanges, or the documented ones until a recording exists (ADR 0006, section 7). `pnpm adapter-contracts:live` meets the real Graph and Slack by hand, never in CI, and records what they answered.
- Test helpers and vitest are imported by tests only, enforced by Biome.
- `OFRECORD_TEST_WORKERS` caps the workers of every test runner when several worktrees test at once (`testWorkers()` in `packages/typescript-config/test-workers.ts`; each config's comment says how it splits the cap). Unset, each runner keeps its own default, so CI does not set it; `pnpm test` reads it from the shell, not `.env`.

CI may be away (its runner minutes run out), so `pnpm ci:local` is the gate before pushing: it runs the workflow's own steps from `.github/workflows/ci.yml` in a clean checkout of HEAD, so a step added to the workflow is a step of `ci:local` with no edit (`tools/ci-local.ts` explains what it runs, skips, and caches; `pnpm test:tools` tests its reader). CI runs on a budget of runner minutes: a pull request runs `checks` and the oracle (`docs/research/authz`: the visibility model as a SpiceDB schema and the isolation rules as assertions, which Go runs), the browser tests run on `main` and by hand (`workflow_dispatch`), and a newer push cancels the run before it. The `checks` job runs the enforcement scripts first, then checks the migrations match the schema, then `pnpm turbo run typecheck test build` (each `test` and `typecheck` depends on its package's `transit` task, so a change upstream invalidates a cached result), then that the committed route tree and OpenAPI document are current, that no API version the document serves breaks against its snapshot under `apps/api/openapi/` (`pnpm api:compat`, ADR 0015), and that the dependency tree has not changed.

## Conventions

TypeScript strict, ESM, Node LTS; zod for schemas; Drizzle for the database. UUIDv7 ids, `timestamptz` UTC, `created_by_actor_id` on every table. Plain-language user-facing strings, short sentences, no em-dashes.
