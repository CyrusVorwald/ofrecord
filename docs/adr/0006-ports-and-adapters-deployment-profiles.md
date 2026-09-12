# ADR 0006 — Ports and adapters for every environment-varying dependency, selected by deployment profile

**Status:** Accepted, 2026-09-12. The port/adapter/profile pattern and the no-in-process-SAML rule are commitments; named providers (WorkOS, Keycloak) are current adapter selections and may change without superseding this ADR.

## Context

One codebase serves at least four segments (commercial SaaS, state/local, federal civilian boundary, IL5), and the right provider for identity, email, storage, keys, and inference differs per segment and per boundary (ADR 0005). Swappability of these dependencies is a standing product requirement; retrofitting it later is a rewrite.

## Decision

Every environment-varying dependency — identity, email, storage, KMS, model gateway, and any future addition (SIEM export, payments) — follows one pattern:

- The core defines a **port**: an interface in `packages/ports`, owned by the core, written to the core's needs.
- **Adapters** in `packages/adapters/*` implement ports for concrete providers.
- A **deployment profile** — configuration, not code — selects adapters at startup. The core never imports an adapter.

Identity is the worked example (current adapter selections, per the status note). The SaaS profile uses a WorkOS adapter: SAML termination, SCIM directory sync, and customer-IT self-serve IdP onboarding all happen outside our process and outside our SBOM; per-connection pricing is accepted as support-time arbitrage. Boundary profiles use direct OIDC via `openid-client` against the agency IdP (PIV/CAC through their federation) — nothing external in the auth path.

**SAML never terminates in-process.** Both Node SAML library lineages show recurring critical signature-bypass CVEs (seven across the lineages, including 2026). SAML terminates at a per-profile external broker — WorkOS on SaaS, agency IdP federation or a Keycloak bridge in boundaries — and the application consumes OIDC only. If a contract ever forces in-process SAML, the fallback is `@node-saml` ≥ 5.1.0, isolated behind the identity port.

## Alternatives considered

- **Direct SDK calls with environment switches** — rejected: conditional imports scatter boundary assumptions through the core; the IL5 build must not even contain SaaS-vendor code paths.
- **In-process SAML (passport-saml / @node-saml)** — rejected on the CVE history above; signature verification bugs in the auth path are existential.
- **A DI framework (NestJS-style)** — rejected: framework weight and vocabulary for what is a small, compile-time-known set of adapters wired from config.
- **Per-segment forks or build flavors** — rejected: N codebases to keep honest; profiles keep it one artifact with different wiring.

## Consequences

- New deployment shapes are a profile file plus, at most, new adapters — the core does not change; this is what makes ADR 0005's shape matrix affordable.
- Ports keep vendor code out of the SBOM for boundaries that never load it, provided packaging actually excludes unselected adapters — that exclusion is part of this decision.
- Negative: indirection tax — every external touch goes through an interface even where only one adapter exists today, and ports must be designed to the least-capable intended provider, sacrificing vendor-specific conveniences.
- Negative: the profile matrix multiplies integration testing; each shipped profile needs its adapter set exercised in CI, not just the SaaS defaults.
- The hand-rolled SCIM subset is deferred indefinitely: WorkOS covers SaaS SCIM, boundary profiles JIT-provision from OIDC claims; build it only on contractual demand.
