# ADR 0006: Ports, adapters, and the deployment profile

**Status:** Accepted 2026-10-09. Restructured 2026-10-13: absorbs ADR 0009's allowed-service list and egress rule, and ADR 0011's widening of the list to every adapter; the identity example moved to [deployment profiles](../deployment-profiles.md).

## Context

One codebase serves commercial SaaS, state and local, federal civilian boundary, and IL5 deployments ([ADR 0005](0005-agency-boundary-delivery.md)), and the right provider for identity, email, storage, keys, and inference differs per segment and boundary. Retrofitting swappability later is a rewrite.

A boundary makes no call outside its profile and allows no vendor-controlled endpoint (ADR 0005), and each release ships into it with an SBOM. So each shape needs more than its own providers: it needs an image without the adapters it does not select, and a fixed set of hosts the API may reach.

Where the API may call was first settled for models: [ADR 0009](0009-model-gateway.md), as first accepted, made the profile's allowed-service list the one allow-list for a model's host, model, and region. [ADR 0011](0011-public-registries.md) then gave each public registry a port and put its hosts on the same list, so the list now covers adapters other than models, and [ADR 0018](0018-integrations-and-the-extension-platform.md) adds each chat cloud's hosts and a boundary's Webhook destinations. The profile selects the adapters and fixes the hosts they may call.

## Decision

### 1. Every environment-varying dependency is a port

Every environment-varying dependency, such as identity, email, storage, keys, document sources, and models, follows one pattern:

- The core defines a **port**: an interface in `packages/ports`, written to the core's needs, not to a provider's API.
- **Adapters** in `packages/adapters/*` implement ports for concrete providers.
- Every external touch goes through a port, even where only one adapter exists, and a port is designed to the least capable provider it is meant to serve.

The ports, the adapter each shape selects for each, and what selects no adapter yet are in [deployment profiles](../deployment-profiles.md), Ports and adapters. Later ports follow the same pattern, among them a port per public registry (ADR 0011) and the chat port (ADR 0018).

### 2. The deployment profile selects the adapters

- A **deployment profile**, configuration and not code, selects adapters at startup ([deployment profiles](../deployment-profiles.md), Profile file).
- The core never imports an adapter. The profile loader is the only place one is imported, and it wires the small set of adapters, known at compile time, by hand from the profile.
- One codebase serves every segment and shape: no fork or build flavor per segment, and no direct SDK call behind an environment switch in the core.
- Named providers are current adapter selections and may change without amending this record.

### 3. Packaging leaves out what a profile does not select

Ports keep vendor code out of boundary SBOMs only if packaging excludes the adapters a profile does not select, so that exclusion is part of this decision: an image and its SBOM carry only the adapters its profile selects, and the IL5 build contains no SaaS-vendor code path. The [roadmap](../roadmap.md) schedules the exclusion (Phase 4).

### 4. SAML never terminates in the process

Both Node SAML library lineages show recurring critical signature-bypass vulnerabilities. SAML terminates at an external broker per profile, and the application consumes OIDC only. Which provider or broker stands behind the one OIDC adapter in each shape, and how Members are provisioned, are the spec's ([deployment profiles](../deployment-profiles.md), Ports and adapters).

### 5. The allowed-service list is the one allow-list

The profile's allowed-service list is the one source of truth for where the API may call. It names each service's host and, for a model, the pinned model and region an adapter may use. It covers every adapter, models and others alike, each entry matched on host; section 6 says what it holds until the boundary profiles ship. The profile's shape says which adapters the profile may select. The loader refuses to start an adapter its shape does not allow, or one whose host, pinned model, or region the list does not name. Adding a host is a recorded decision.

### 6. The network enforces the list too

A claim about egress means nothing in code alone, so the list is also a network control, which the deployment kit carries with its control statement. The network refuses every destination the list does not name: in SaaS by the platform's egress rules, built from the same list, and in a boundary by the boundary's own controls, which an outbound-call assertion in CI checks. The rule covers every service the API calls, identity and email among them, not only models.

Until Phase 4 the list holds the model providers (`jev` and `claude`, and in Phase 3 the text provider) and the registries (`fac`), and a boundary's `endpoint` host joins it with the outbound-call assertion. Until then identity, email, and the metadata server are governed by the Allowed services table in [deployment profiles](../deployment-profiles.md), and SaaS's egress rules are built from the list and that table.

### 7. Each adapter is exercised in CI

Each shipped profile's adapter set is exercised in CI, adapter by adapter. Where a port has a contract suite in `packages/ports/src/testing`, every adapter of that port runs it, and `pnpm adapter-contracts` checks that it does; how the ports without a suite are proven is the spec's ([deployment profiles](../deployment-profiles.md), Ports and adapters). Only the dev profile ships today. The outbound-call assertion for a boundary profile arrives with the boundary profiles in Phase 4.

## Alternatives considered

- **Direct SDK calls with environment switches**, rejected: boundary assumptions scatter through the core, and the IL5 build must not contain SaaS-vendor code paths.
- **Per-segment forks or build flavors**, rejected: N codebases to maintain.
- **A dependency-injection framework**, rejected: framework weight for a small, compile-time-known set of adapters wired from config.
- **In-process SAML**, rejected on the vulnerability history.
- **A list per layer**, as an earlier draft of ADR 0009 kept: the profile shape's allowed adapters, a gateway's providers, models, and regions, and the model pinned in each adapter. Rejected: a model change touched all three, and nothing checked that they agreed.

## Consequences

- A new deployment shape is a profile file plus, at most, new adapters.
- Until the network rule exists, the loader's refusal is the control, and "no egress outside the profile" is a property of the code only.
