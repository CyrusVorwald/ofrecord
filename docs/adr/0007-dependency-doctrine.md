# ADR 0007 — Dependency doctrine: four reasons to import, otherwise roll a bounded implementation

**Status:** Accepted, 2026-09-12. The appendix ledger is descriptive and may churn without superseding this ADR.

## Context

Every release ships an SBOM into customer security reviews (ADR 0005); every transitive dependency is scan noise, a supply-chain surface, and a potential unpatched liability. The npm ecosystem's failure mode is concrete: SheetJS's npm distribution froze in 2022 and carries two unpatched HIGH CVEs. At the same time, hand-rolling the wrong things (parsers for hostile input) is worse than importing them.

## Decision

Import a runtime dependency only when it is one of:

1. **Adversarial-input parsing** — code that must survive hostile bytes (MIME, XLSX, crypto, JWT/OIDC).
2. **OS-scale software** — infrastructure with its own ecosystem gravity (Postgres driver, browser engine).
3. **Official SDKs of moving specs** — where tracking the spec is the vendor's job (MCP SDK, cloud auth).
4. **True winner-class adoption** — a de-facto standard whose ubiquity is itself the audit answer (zod).

Everything else is rolled as a bounded in-house implementation: study the reference implementation, port its test suite, implement only the subset the product needs. Rolled so far: the Postgres job queue (SKIP LOCKED; reference pg-boss), SCIM subset, PDF orchestration on playwright-core, diagram layout for our restricted net shapes, the route/tool registry (REST + OpenAPI + MCP from one definition), rate limiting, webhooks, magic links, the Vertex REST fallback client, and the Run loop (no agent frameworks — Runs must log prompts and outputs verbatim).

Gates that apply to every import: **MIT/Apache-2.0/BSD licenses only** (no AGPL, no copyleft); a **transitive-tree budget** — the whole tree is weighed, not the top-level package (hono was chosen over fastify on this ground); versions pinned; majors of fast-moving SDKs (the `ai` SDK) upgraded as deliberate events, never routine bumps.

## Alternatives considered

- **Default-to-npm (import freely, audit later)** — rejected: SBOM noise and abandonware risk compound per boundary customer; the SheetJS case is the standing counterexample.
- **Zero dependencies (vendor or write everything)** — rejected: adversarial-input parsing is exactly where fresh hand-rolled code is most dangerous.
- **Forking libraries into the monorepo** — rejected: all the maintenance, none of the upstream; a bounded reimplementation of the needed subset is smaller and owned honestly.

## Consequences

- The runtime tree stays small enough to read, scan clean, and defend line-by-line in a security review.
- Negative: real engineering time goes into infrastructure others get free, and rolled code can harbor subtle bugs — mitigated, not eliminated, by porting reference test suites.
- Negative: some best-in-class tools are excluded on license or tree size regardless of quality.
- Every proposed import is an explicit decision against the four categories; the ledger below is reviewed on each addition.

## Appendix — runtime ledger (13 packages, pinned; as of 2026-09-12)

zod · pg · drizzle-orm (≥ 0.45.2 CVE floor; v1.0-rc migration planned) · hono · openid-client · postal-mime · exceljs (behind an adapter; replaceable by a minimal in-house reader if its tree causes audit noise) · @modelcontextprotocol/sdk · ai · @ai-sdk/google-vertex (caged inside the model gateway) · google-auth-library · playwright-core · OpenTelemetry (per-boundary sinks).
