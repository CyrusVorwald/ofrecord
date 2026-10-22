# ADR 0006: Ports, adapters, and the deployment profile

## Context

One codebase serves commercial SaaS, state and local, federal civilian boundary, and IL5 deployments ([ADR 0005](0005-agency-boundary-delivery.md)), and the right provider for identity, email, storage, keys, and inference differs per segment and boundary. Retrofitting swappability later is a rewrite.

A boundary makes no call outside its profile and allows no vendor-controlled endpoint (ADR 0005), and each release ships into it with an SBOM. So each shape needs more than its own providers: it needs an image without the adapters it does not select, and a fixed set of hosts the API may reach.

The hosts the API may reach include model and speech providers ([ADR 0009](0009-model-gateway.md)), meeting platforms ([ADR 0018](0018-meetings.md)), public registries ([ADR 0010](0010-public-registries.md)), and each chat cloud and a boundary's Webhook destinations ([ADR 0014](0014-integrations-and-the-extension-platform.md)). The profile selects the adapters and fixes the hosts they may call.

## Decision

### 1. Every environment-varying dependency is a port

Every environment-varying dependency, such as identity, email, storage, keys, document sources, and models, follows one pattern:

- The core defines a **port**: an interface in `packages/ports`, written to the core's needs, not to a provider's API.
- **Adapters** in `packages/adapters/*` implement ports for concrete providers.
- Every external touch goes through a port, even where only one adapter exists.
- **A port is a required core plus optional members.** What every provider it serves can do is a required member. What only some can do is an optional member that an adapter declares by having it, such as the context source's member check (`checksMember`), email's `deliveryReports`, or chat's `tab`. The core reads the declaration, never the provider's name. A port held to the least capable provider would lose the member check or the delivery reports, which is why the ports are not written that way. This is the shape of the MCP SDK's declared server capabilities.

- **An adapter reads a vendor's answer through a schema at the boundary.** Each field it relies on is parsed by a small zod schema that names only those fields (`vendorShape`), so a missing or mistyped one is `provider_error` where the answer arrives, never the text "undefined" or an Invalid Date stored far from the adapter. A cast or `String()` on a vendor's field is not used for that. The Graph meeting, subscription, message thread and calendar event, and Google's calendar event, are read so today; Slack's answers follow when its held adapter moves.

The ports, the adapter each shape selects for each, and what selects no adapter yet are in [deployment profiles](../deployment-profiles.md), Ports and adapters. Later ports follow the same pattern, among them a port per public registry (ADR 0010) and the chat port (ADR 0014).

**Retries.** One layer tries again, so retries never multiply across layers, as Google's SRE guidance asks:

- **An adapter classifies a failure and does not decide to try again.** It refuses with a `PortError` whose code says what happened, and calls out through the one vendor client in `packages/ports` (`vendorClient`), which never tries again itself. The client refuses a provider's answer with a status other than 2xx as a `ProviderRefusal`, carrying the status and the wait its `Retry-After` names.
- **The job is the one retry layer.** The worker decides from the thrown error (`retryOf`). It asks again for every failure except a code `isFinal` names (an ended grant or consent, a policy, a request the provider will not take as sent, a refusal that repeats, a credential or key that does not hold) and the service's own refusal below 500 other than a conflict or a request still in flight. A final failure completes the job at once and is recorded as one whose attempts ran out. The next try goes no sooner than the wait a provider named, found on the error or its causes, held to an hour. Final codes are listed and everything else is retried, as BullMQ and Temporal make "do not retry" the exception.
- **An adapter may try once more in place only when the request was certainly not processed and the wait fits the call's limit.** That means a 429, 503 or 412 with a short `Retry-After`, or a 401 on a held token it can renew. The second try has its own time limit. It never repeats a request that may have been processed, such as one that timed out or lost its connection after sending; that choice is the job's.

Where it stands: Slack alone still calls through `boundedFetch`, the vendor client's core with a refusal of its own. Slack raises its own refusal class and waits once in place; it moves to `vendorClient` in its own change, and `boundedFetch` then goes. `claude` calls through Anthropic's SDK with its retries off ([ADR 0009](0009-model-gateway.md), section 1), and reads the SDK's refusals into the same codes and `ProviderRefusal`. The Bot Connector waits once in place through `vendorClient` (`waitOnce`). `ProviderRefusal` is the interim form: Slack's class declares its own `retryAfterMs`, so once it goes, `status` and `retryAfterMs` move onto `PortError` itself and the subclass goes.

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

Until Phase 4 the list holds the model providers (`jev` and `claude`, and from wave 6 the text provider), the speech provider (`google-stt`, wave 6), the meeting platforms a Meeting fetches transcripts and calendars from (Microsoft Graph by cloud, wave 6), and the registries (`fac`), and a boundary's `endpoint` host joins it with the outbound-call assertion. Until then identity, email, and the metadata server are governed by the Allowed services table in [deployment profiles](../deployment-profiles.md), and SaaS's egress rules are built from the list and that table.

### 7. Each adapter is exercised in CI

Each shipped profile's adapter set is exercised in CI, adapter by adapter. Where a port has a contract suite, every adapter of that port runs it, and `pnpm adapter-contracts` checks that it does; how the ports without a suite are proven is the spec's ([deployment profiles](../deployment-profiles.md), Ports and adapters). Only the dev profile ships today. The outbound-call assertion for a boundary profile arrives with the boundary profiles in Phase 4.

A contract suite covers what the service relies on, not only the happy path:

- **Optional members.** It runs each optional member's cases when the adapter has it. The adapter is registered with the members it has (`{ optional: [...] }`, or a flag such as `{ reports: true }`), and one case asserts it has exactly those. A case for a member the adapter lacks is then not registered, never passed without asserting. A member with one implementer whose own tests already prove it end to end (chat's `oauth`, Slack's) gets its cases when a second implementer arrives, since a shared suite with one implementer adds nothing.
- **Documented refusals.** It asserts each refusal the port documents and the service branches on, through a fixture hook that makes the stand-in answer that refusal in the provider's own form. The chat fixture's `refuse` is one example. The adapter's own tests then keep only the mapping of its provider's words.
- **No vacuous cases.** A case for something an adapter cannot show, such as the request an in-process adapter never sends, is not registered for it (`{ calls: false }`).

**What a stand-in is drafted from, and the live check.** A contract run against a stand-in written from a vendor's documentation proves the adapter agrees with its author's reading, not with the vendor. So:

- **Provenance.** Every fixture says where it came from. A file of vendor exchanges (`ports/testing/exchanges.ts`) says `recorded`, with the date and the adapter, or `documentation`, with the pages. Hand-drafted fixtures sit under a `drafted` name with a README naming their pages.
- **Replay.** Each vendor adapter with a live check has a replay test that runs it against its exchanges: the recorded file once one exists, else the documentation file.
- **The live check.** Each adapter's `test:live` script (`pnpm --filter @ofrecord/adapter-teams test:live`, and the same for `adapter-slack`) runs its `*.live.ts` against the real vendor with a test account's credentials, and records every exchange as the recorded file, with credentials and people redacted and the check's own tenant and accounts swapped for placeholders; it refuses to write a file that still holds one. It runs by hand, before a profile selects the adapter and when the adapter's version is raised, and never in CI, which it refuses. Its result is recorded with the adapter's version in DECISIONS.md, as an evaluation run is (ADR 0009). This follows Fowler's contract test, run against the real service outside the deployment pipeline. Graph's meetings and Slack's chat have one today.

## Alternatives considered

- **Direct SDK calls with environment switches**, rejected: boundary assumptions scatter through the core, and the IL5 build must not contain SaaS-vendor code paths.
- **Per-segment forks or build flavors**, rejected: N codebases to maintain.
- **A dependency-injection framework**, rejected: framework weight for a small, compile-time-known set of adapters wired from config.
- **In-process SAML**, rejected on the vulnerability history.
- **A list per layer**: the profile shape's allowed adapters, a gateway's providers, models, and regions, and the model pinned in each adapter. Rejected: a model change touched all three, and nothing checked that they agreed.

## Consequences

- A new deployment shape is a profile file plus, at most, new adapters.
- Until the network rule exists, the loader's refusal is the control, and "no egress outside the profile" is a property of the code only.
