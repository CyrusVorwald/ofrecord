# ADR 0007 — Dependency doctrine: four reasons to import, otherwise roll a bounded implementation

**Status:** Accepted

## Context

Every release ships an SBOM into customer security reviews; every transitive dependency is scan noise, supply-chain surface, and potential unpatched liability. The npm failure mode is concrete: SheetJS's npm distribution froze in 2022 with unpatched HIGH vulnerabilities. Hand-rolling the wrong things, parsers for hostile input, is worse than importing them.

## Decision

Import a runtime dependency only when it is one of:

1. **Adversarial-input parsing** — code that must survive hostile bytes: MIME, XLSX, crypto, OIDC.
2. **OS-scale software** — infrastructure with its own ecosystem gravity: the Postgres driver, a browser engine.
3. **Official SDKs of moving specs** — where tracking the spec is the vendor's job: the MCP SDK, cloud auth.
4. **Winner-class adoption** — a de-facto standard whose ubiquity is itself the audit answer: zod, React, the TanStack libraries.

Everything else is a bounded in-house implementation: study the reference, port its tests, implement the subset needed. Planned in-house: the Postgres job queue, PDF orchestration on playwright-core, the route and tool registry, webhooks, magic links, the Run loop (no agent frameworks; Runs must log prompts verbatim).

Gates on every import: MIT, Apache-2.0, or BSD only; the whole transitive tree is weighed, not the top-level package; versions pinned; majors of fast-moving SDKs upgraded deliberately. Each import is recorded in `DECISIONS.md` with its reason.

## Alternatives considered

- **Import freely, audit later** — rejected: SBOM noise and abandonware risk compound per boundary customer.
- **Zero dependencies** — rejected: adversarial-input parsing is where fresh code is most dangerous.
- **Forking libraries into the monorepo** — rejected: all the maintenance, none of the upstream.

## Consequences

- The runtime tree stays small enough to read and defend in a security review.
- Engineering time goes into infrastructure others get free, and rolled code can harbor bugs; ported reference tests mitigate.
- Some best-in-class tools are excluded on license or tree size regardless of quality.
