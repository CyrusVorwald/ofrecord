# ADR 0006 — Ports and adapters for every environment-varying dependency, selected by deployment profile

**Status:** Accepted

## Context

One codebase serves commercial SaaS, state and local, federal civilian boundary, and IL5 deployments, and the right provider for identity, email, storage, keys, and inference differs per segment and boundary. Retrofitting swappability later is a rewrite.

## Decision

Every environment-varying dependency (identity, email, storage, KMS, document sources, models) follows one pattern:

- The core defines a **port**: an interface in `packages/ports`, written to the core's needs.
- **Adapters** in `packages/adapters/*` implement ports for concrete providers.
- A **deployment profile**, configuration not code, selects adapters at startup. The core never imports an adapter.

Identity is the worked example. SaaS uses a WorkOS adapter so SAML termination and SCIM happen outside the process and the SBOM. Boundary profiles use direct OIDC against the agency IdP with nothing external in the auth path.

**SAML never terminates in-process.** Both Node SAML library lineages show recurring critical signature-bypass vulnerabilities. SAML terminates at an external broker per profile; the application consumes OIDC only.

Named providers are current adapter selections and may change without superseding this ADR.

## Alternatives considered

- **Direct SDK calls with environment switches** — rejected: boundary assumptions scatter through the core, and the IL5 build must not contain SaaS-vendor code paths.
- **In-process SAML** — rejected on the vulnerability history.
- **A dependency-injection framework** — rejected: framework weight for a small, compile-time-known set of adapters wired from config.
- **Per-segment forks or build flavors** — rejected: N codebases to maintain.

## Consequences

- New deployment shapes are a profile file plus, at most, new adapters.
- Ports keep vendor code out of boundary SBOMs, provided packaging excludes unselected adapters; that exclusion is part of this decision.
- Every external touch goes through an interface even where one adapter exists, and ports are designed to the least-capable intended provider.
- Each shipped profile needs its adapter set exercised in CI.
- A hand-rolled SCIM subset is deferred indefinitely: WorkOS covers SaaS SCIM, boundary profiles provision from OIDC claims.
