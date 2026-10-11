# OfRecord

Intent and reading order: `README.md`. Principles: `docs/product-principles.md`.

## Read first

`docs/README.md` indexes the specifications. They are authoritative over code: when they disagree, fix the document first. `docs/adr/` holds accepted architecture decisions; change one by writing a superseding ADR. `DECISIONS.md` records choices not covered by a spec or ADR. `OPEN_QUESTIONS.md` holds questions only the product owner can answer; make the reversible choice and continue.

## Working loop

Plan, build, review. Each work package in `docs/phase-1-plan.md` starts with a plan naming the spec sections it implements and the tests that prove it, is built with its tests, and is reviewed against the spec before merge. Commit only when asked.

## Layout

```
apps/
  web/         TanStack Start app, laid out and ruled by docs/client-architecture.md; shadcn components come from packages/ui.
  api/         Hono server. One production process: API, event stream, email pages, and the built web app. The profile loader here is the only place adapters are imported.
dev/           Keycloak realm import and the sample documents the local folder source lists.
packages/
  schemas/     zod definitions and the operation contracts (`src/contracts`); the single source for the router, OpenAPI, MCP, and client types.
  engine/      pure; no I/O; depends only on schemas. Definition, evaluate, commands with preview, verify.
  ports/       interfaces: identity, email, storage, kms, document source, document processing, PDF renderer, model, audit filings, clock; contract suites in src/testing; and the helpers every adapter shares (`confidenceOf`, `boundedFetch`, `visibleText`), kept here because adapters may not import each other.
  adapters/*   implement ports; never imported by core. oidc serves every profile; chromium renders PDFs in every profile; local is the dev set; endpoint fronts a typed-decision endpoint the deployment authorizes.
  db/          Drizzle schema, migrations, roles, grants, RLS, schema tests.
  service/     implements the operation contracts with handlers and services; owns transactions, projections, idempotency, the job queue, notifications and emailed links, and the read model of the emailed pages.
  ui/          shadcn components as shipped (README.md), the class recipes the server pages share (src/classes), and the design tokens (src/styles/theme.css). No product code.
  typescript-config/
```

Toolchain: Node 24, pnpm 11 (versions in the `pnpm-workspace.yaml` catalog), TypeScript 6, Turborepo, Vite, Biome, Vitest, Playwright, and Storybook for the web app's components (`pnpm --filter @ofrecord/web storybook` on port 6006). The API and the scripts in `tools/` run their TypeScript sources directly under Node; there is no server build step, and the shared tsconfig sets `erasableSyntaxOnly` so typecheck refuses syntax Node cannot strip (parameter properties, enums, namespaces).

`turbo boundaries` enforces the layering with allow-lists in `turbo.json` keyed by tags declared in each package's `turbo.json`: `engine` imports only `schemas`; `ports`, `schemas`, `db`, and `ui` import no workspace package; `typescript-config` is `config`, which every tag may import; `service` imports `engine`, `ports`, `db`, `schemas`; adapters import `ports`; `web` imports `schemas` and `ui`; `api` imports everything but `web`, and `ui` only at build time: its tests generate the server pages' stylesheet and recipe classes from `ui` into committed files under `apps/api/src/styles`, which the running API reads without importing `ui`. Within `api`, only `src/profile.ts` may import an adapter, enforced by Biome, which `pnpm lint-selftest` proves; `pnpm test-support-imports` checks that only tests import a `testing/` or `fixtures/` directory by a relative path, which Biome cannot see, and `pnpm lint-selftest` proves it.

## Rules lint enforces

- The product's nouns are the glossary's (`docs/glossary.md`), every sentence follows its "How the product writes" (lowercase common nouns, names as authored and unquoted, sentence-case headings), and the engine renders every sentence about a Case; `packages/engine/src/writing.test.ts` checks the engine's. A word the glossary bans never appears in UI strings, registry descriptions, API fields, error messages, or generated documents: each begins as a literal in the source, so `pnpm banned-words` scans the literals of the user-facing packages and the property names in `packages/schemas`, and `pnpm lint-selftest` proves its match.
- A relative import carries its `.ts` extension in `apps/api`, `tools`, and every package but `ui`, since Node runs those sources and bundler resolution would hide the missing extension (Biome `useImportExtensions`, proved by `pnpm lint-selftest`).
- Every runtime import cites one of the four reasons in ADR 0007 in `DECISIONS.md`. Licences from ADR 0007's list only, with its exceptions pinned per package, checked by `pnpm licenses:check`. Pinned in the catalog. `pnpm tree:report` fails on a production package added, removed, or swapped against the lists in `tools/tree-baseline.json`.
- Adapters implementing storage, keys, a document source, document processing, the PDF renderer, typed decisions, or audit filings run the port's contract suite; `pnpm adapter-contracts` checks it.
- Nothing unused stays and duplication and complexity only fall: `pnpm knip` fails on an unused file, export, type, dependency, or catalog entry and on an unlisted or unresolved import; `pnpm quality` fails on a duplicated block of 50 tokens and 5 lines missing from `tools/jscpd-baseline.json`, on a cognitive complexity suppression whose site `tools/quality-baseline.json` does not list (Biome's limit is 15, warnings fail `pnpm check`), and on a `packages/ui` module nothing imports; `pnpm size:report` fails when a package's code grows more than 5% or 100 lines past `tools/size-baseline.json` and prints any growth within that; a baseline is raised only in the commit that says why, each with its reason (`--accept-growth "<reason>"`, `--update <package> "<reason>"`, `--update "<reason>"`), and `pnpm lint-selftest` proves knip's, jscpd's, the suppression list's, size-report's, and tree-report's checks bite.
- Every write is classified soft or command. Commands go through the engine under the Case row lock and are never optimistic.
- Every new table carries `organization_id` (and `project_id` if Project-owned), an RLS policy, and an RLS test.
- Append-only tables get `REVOKE UPDATE, DELETE` for `ofrecord_app` and a line in the immutability test.

## Tests

Engine: a fixture per finding asserting the rendered sentence. Schema: connects as each role and asserts grants and RLS on every table. Service and API: real Postgres in CI; every registry operation has a test. Web: pure functions and hooks have Vitest unit tests, and a component's states are its stories, each a test that Vitest runs in Chromium with axe, a violation failing it (`vitest.config.ts` runs both projects, so `turbo run test` covers them). Browser: Playwright against the production process, in three projects: `desktop`, `phone` (390 px, JavaScript on), and `phone-no-js`, where the email approve flow alone runs with JavaScript disabled. Design system: the palette meets WCAG 2.2 AA in both modes and every recipe colour is a token (`packages/ui`); the server pages' generated stylesheet, classes, and icons equal a fresh build (`pnpm --filter @ofrecord/api render` regenerates them), and every page view uses only classes the stylesheet defines, no palette colour, no style attribute, and a policy hash equal to its `<style>`. The notices take the tokens as hex from `packages/service/src/palette.ts`, held equal to `theme.css`, and each kind's subject, text, and HTML equal its committed snapshot (`pnpm --filter @ofrecord/service exec vitest run src/notifications/templates.test.ts -u` regenerates them). Client: the web build fails if the built client ships zod, contract text, or an address of another origin it does not name (`tools/check-client.ts`). Determinism: Audit package and `as_of` reads generated twice and diffed. Mutation: Stryker is a hand tool, not a gate: `pnpm --filter @ofrecord/engine mutation` runs it incrementally on the engine when a reviewer wants the survivor list, each survivor read as a branch no fixture pins, never pinned to move a score; CI does not run it. CI runs on a budget of runner minutes: a pull request runs `checks` and the oracle, the browser tests run on `main` and by hand (`workflow_dispatch`), a newer push cancels the run before it, and Stryker runs nowhere in CI. CI runs the enforcement scripts first (`pnpm check`, `typecheck:tools`, `boundaries`, `test-support-imports`, `adapter-contracts`, `lint-selftest`, `knip`, `quality`, `size:report`, `turbo-graph`, `banned-words`, `licenses:check`, `audit`) and checks the migrations match the schema, then `pnpm turbo run typecheck test build` (Biome already ran over the whole repository in `pnpm check`; each `test` and `typecheck` depends on its package's `transit` task, so a change upstream invalidates a cached result), then checks the committed route tree and the committed OpenAPI document (`pnpm --filter @ofrecord/api openapi:write`, then `git diff --exit-code`) are current and the dependency tree has not changed. Nothing is done with failing or skipped tests; a test that needs a service reads its variable through `requireService` from `@ofrecord/ports/testing` (or the `DATABASE_URL` setup in `packages/db`), skips locally when it is unset, and fails in CI. Test helpers and vitest are imported by tests only, enforced by Biome.

## Conventions

TypeScript strict, ESM, Node LTS; zod for schemas; Drizzle for the database. UUIDv7 ids, `timestamptz` UTC, `created_by_actor_id` on every table. Plain-language user-facing strings, short sentences, no em-dashes.
