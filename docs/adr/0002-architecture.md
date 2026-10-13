# ADR 0002: Architecture: a modular monolith on Postgres, a pure engine, ports and adapters by deployment profile, and the dependency doctrine

**Status:** Accepted. Consolidates ADRs 0002, 0004, 0006, and 0007 on 2026-10-13; each part keeps the date it was first accepted, given in its section; the records it replaces are in the repository's history. It serves the delivery of [ADR 0005](0005-agency-boundary-delivery.md), and relates to [ADR 0001](0001-data-and-history.md) (what Postgres holds), [ADR 0003](0003-writes-sync-and-undo.md) (commands), [ADR 0009](0009-models-and-checks.md) (model calls and egress), [ADR 0011](0011-integrations-and-the-api.md) (more ports), and [ADR 0017](0017-people-and-agents-decide.md) (who decides, and what a Run records).

## Context

OfRecord ships into government boundaries, where every infrastructure service is a line in a security review and every transitive dependency in the SBOM is scan noise, supply-chain surface, and a possible unpatched liability: SheetJS's npm distribution froze in 2022 with unpatched HIGH vulnerabilities. One codebase serves SaaS, state and local, federal civilian, and IL5, whose providers of identity, email, storage, keys, and inference differ; swappability added later is a rewrite. The expected scale per deployment, a DECISIONS.md value, needs no components that scale apart.

A Case evolves after it starts: documents change after approval, an office joins midway, a Requirement is waived. The engine must say what remains and who may discharge it, explain every state, and drive every surface from one evaluation, with no engine vocabulary reaching people.

## Decision

### 1. A modular monolith on Postgres (2026-09-12)

- One deployable application, the API, plus worker processes for CPU-bound work: PDF rendering and imports.
- Postgres is the backbone: relational data, the temporal and case history, the job queue (`FOR UPDATE SKIP LOCKED`), full-text search, and vectors. An optional read replica isolates `query-sql`.
- Infrastructure stays at compute, managed Postgres, object storage, KMS, and a model endpoint ([Deployment profiles](../deployment-profiles.md), Allowed services).
- Images are FIPS-capable and distroless. [Deployment profiles](../deployment-profiles.md) records one exception, open until Phase 4 packaging: the PDF renderer's worker image, on a slim glibc base. Its Chromium opens no network connection, so the FIPS posture rests on the API image and the database driver.

### 2. TypeScript everywhere (2026-09-12)

TypeScript on Node LTS. The OpenAPI document, the MCP tools, and the client types generate from the zod definitions in `packages/schemas`, a pipeline that needs one language, and the risk class is logic, not memory.

### 3. A pure engine whose unit is the Requirement (2026-09-12; the obligation model since 2026-09-13)

`packages/engine` has no I/O, imports only `packages/schemas`, and takes no runtime dependency other than zod, so it can leave the monolith. Its unit is the Requirement, an obligation with applicability, dependencies, a satisfaction rule, an assignment policy, and an enforcement level. Stages group Requirements; Milestones are sets of them.

- One evaluation over facts, Evidence, Decisions, and Requirement changes gives each Requirement's status and explanation, the Milestones reached, and what an Actor may do, for every surface.
- Every change to a Case is a command with a preview. Return, reopen, waiver, override, and Requirement changes are commands with reasons, not graph edges or privileged edits; sequencing is a dependency.
- Decisions are immutable; whether one still satisfies is evaluated under the impact policy.
- Evaluation calls nothing outside the process. [ADR 0017](0017-people-and-agents-decide.md)'s fixed rule (section 10) and Envelope (section 12) are evaluated by the same pure tests as applicability (`appliesWhen`).
- It borrows bounded subsets of DMN 1.5 (unary tests and rule tables) for rules, CMMN 1.1 (stages, level-triggered dependencies, discretionary items) for plans, and the Business Motivation Model for enforcement levels. It adopts no notation, interchange format, or engine from them and claims no conformance.
- The service runs it in the execution core ([Case model](../case-model.md), Execution core): per-Requirement state, one transaction per command under the Case row lock, idempotent commands, durable timers, an outbox. State is truth; history is evidence.

### 4. Verification on every save (2026-09-12; structural since 2026-09-13)

No definition with a blocking finding is saved: a cycle, an unsatisfiable rule, a mandatory Requirement a final Milestone does not require, overlapping or conflicting table rules, an unknown reference, or a judgement asked of an Actor that may not decide one ([ADR 0017](0017-people-and-agents-decide.md), section 2). Findings are plain sentences ([Process definition](../process-definition.md), Verification).

Verification is structural and fast, so it runs within the save request, not in a worker. It explores no Case's states, so there is no state space to cap; the rule checks sweep a table's inputs once, bounded by a DECISIONS.md value (the entry **The rule checks sweep a table's inputs once, and say a gap by its stretch**).

### 5. Ports and adapters by deployment profile (2026-09-12)

Every dependency that varies by environment has a **port** in `packages/ports`, even with one adapter, written to the core's needs and to the least capable provider intended; **adapters** in `packages/adapters/*` implement ports for concrete providers and import no workspace package but `packages/ports`. A **deployment profile**, configuration and not code, selects adapters at startup, and only `apps/api/src/profile.ts` imports one. Packaging leaves unselected adapters out of the image (Phase 4), so boundary SBOMs carry no vendor code. Named providers, listed in [Deployment profiles](../deployment-profiles.md), change without a new record. Where the API may call is [ADR 0009](0009-models-and-checks.md)'s, section 2.

### 6. Identity: SAML never terminates in the process (2026-09-12)

Identity is section 5's worked example. Both Node SAML library lineages show recurring critical signature-bypass vulnerabilities, so SAML terminates at an external broker per profile and the application consumes OIDC only. WorkOS in SaaS keeps SAML termination and SCIM outside the process and the SBOM; boundary profiles use direct OIDC against the agency's identity provider, with nothing external in sign-in. Hand-rolled SCIM is deferred indefinitely: WorkOS covers SaaS, and boundary profiles provision from OIDC claims.

### 7. Four reasons to import (2026-09-12)

A runtime dependency is imported only when it is:

1. **Adversarial-input parsing**, code that must survive hostile bytes (MIME, XLSX, crypto, OIDC).
2. **OS-scale software**, infrastructure with its own ecosystem gravity (the Postgres driver, a browser engine).
3. **An official SDK of a moving spec**, which the vendor tracks (the MCP SDK, cloud auth).
4. **Winner-class adoption**, a de-facto standard whose ubiquity is the audit answer (zod, React, the TanStack libraries).

Anything else is built in-house and bounded: study the reference, port its tests, build the subset needed. So are the job queue, PDF orchestration on `playwright-core`, the route and tool registry, webhooks, magic links, and the Run loop, with no agent framework. What a Run records is [ADR 0017](0017-people-and-agents-decide.md)'s, section 15: references and hashes, not verbatim prompts.

### 8. Gates on every import (2026-09-12; checked in CI with pinned exceptions and a baselined tree since 2026-09-13)

- Permissive licenses only, from a closed list checked over the installed tree (`pnpm licenses:check`). Any other is an exception pinned to one package and license string, with its reason in `DECISIONS.md`.
- The whole transitive tree is weighed and its production packages baselined (`pnpm tree:report`), so growth is a recorded decision.
- Versions are pinned in the catalog, and majors of fast-moving SDKs are upgraded deliberately.
- `DECISIONS.md` records each runtime import with its reason from section 7.

## Alternatives considered

Each was rejected.

- **Microservices, serverless, or a service per concern (Redis, Elasticsearch, a vector database)**: microservices and services per concern each add what an agency must authorize and operate, which that scale does not need; serverless brings cold starts and connection pooling against Postgres, and a worse story for self-contained boundary installs.
- **Go or Rust**: either breaks the single-schema pipeline for speed that scale does not need.
- **A workflow net (Petri net) engine**: it answers "what comes next", not "what remains", so mid-Case changes become migrations, and its loops and joins need soundness checks.
- **BPM engines (Camunda, Flowable), CMMN platforms, or Temporal**: a JVM in every boundary image, BPMN in the UI, and a predefined sequence for work that unfolds with circumstances; few, heavy CMMN implementations, where the product needs a bounded subset with its own explanations; Temporal orchestrates code, not authored obligations.
- **Environment switches around SDK calls, per-segment forks, or a dependency-injection framework**: boundary assumptions scatter and the IL5 build carries SaaS vendors' code; N codebases; framework weight for a few adapters known at compile time.
- **Importing freely, importing nothing, or forking**: SBOM noise and abandonware compound per customer; fresh parsers of hostile input are the most dangerous code; a fork is all the maintenance and none of the upstream.

## Consequences

- One application to build, scan, and hand to an agency, one runbook, one supply chain, and a runtime tree small enough to defend.
- Components cannot scale apart; extraction is the fix, kept possible by package boundaries and ports that `turbo boundaries` and Biome enforce. Postgres is a single point of contention, eased first by the read replica.
- One engine serves the runtime, the editor's live report, `check-process`, `explain-case`, and every preview; its semantics are the team's, proved by a fixture per verification finding and per command preview.
- The application owns thresholds, applicability facts, eligibility mappings, and terminology; the engine owns execution and explanation. Templates are data.
- Separation of duties is enforced at each Decision, not verified, so a definition with an unsatisfiable separation saves cleanly, and the problem surfaces only on a live Case.
- A new deployment shape is a profile file plus, at most, new adapters. Each shipped profile's adapters are exercised in CI, through their port's contract suite where it has one (`pnpm adapter-contracts`).
- Rolled code costs engineering time and can harbor bugs, which ported reference tests mitigate; some best-in-class tools are excluded on license or tree size.
