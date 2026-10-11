# Architecture Decision Records

Format: Context, Decision, Alternatives considered, Consequences. One page each. Accepted records change only by a superseding record.

| ADR | Title |
|---|---|
| [0001](0001-dual-sources-of-truth.md) | Dual sources of truth: temporal attribute values and an append-only case history |
| [0002](0002-pure-engine-verification-on-save.md) | Case engine as a pure package: obligations evaluated, commands previewed, definitions verified on save |
| [0003](0003-two-class-write-model.md) | Two-class write model: optimistic soft data, server-authoritative commands |
| [0004](0004-modular-monolith-on-postgres.md) | Modular monolith on a Postgres backbone, TypeScript everywhere |
| [0005](0005-agency-boundary-delivery.md) | Agency-boundary delivery first, built to the FedRAMP High baseline |
| [0006](0006-ports-and-adapters-deployment-profiles.md) | Ports and adapters for every environment-varying dependency, selected by deployment profile |
| [0007](0007-dependency-doctrine.md) | Dependency doctrine: four reasons to import, otherwise roll a bounded implementation |
| [0008](0008-authorization-in-row-level-security.md) | Row visibility is enforced in Postgres row-level security; no external authorization service |
| [0009](0009-model-gateway.md) | Model calls without a gateway service: provider adapters in process, egress by the profile, the blind sample as the gate |
| [0010](0010-refusal-reason.md) | A provider's refusal is stored under its own reason |
| [0011](0011-public-registries.md) | Public registries are read by polled ports and written as the System's own changes; the System may start a Case on a timer behind a Project setting |
| [0012](0012-events-are-the-replication-log.md) | The events table is the replication log |
| [0013](0013-undo-in-a-toast.md) | Undo for soft writes is a toast, and a delete is held until it closes |
| [0014](0014-undo-toast-timing-and-place.md) | An undo toast stays eight seconds at the bottom right, and an undo says it was done |
| [0015](0015-system-start-channel.md) | The System starts a Case on its own channel |
| [0016](0016-inbox-personal-notification-state.md) | Inbox: personal notification state, per group, beside the frozen notices |
| [0017](0017-assistant-acts-through-mcp-drafts-what-is-sensitive.md) | The assistant acts through the product's MCP tools as the person, and drafts what is sensitive |
| [0018](0018-integrations-and-the-extension-platform.md) | Integrations and the extension platform: Apps act as themselves and never judge, chat buttons are the person's own act, and partner code never touches the page |
| [0019](0019-api-versioning.md) | API versioning: `/api/v1` for a redesign, a dated API version pinned per credential, breaking change only as a change module, versions that change shape and never meaning, and discovery |
