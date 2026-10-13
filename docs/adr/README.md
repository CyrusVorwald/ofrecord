# Architecture decision records

Format: Context, Decision, Alternatives considered, Consequences. Accepted records change only by a later record, which names what it supersedes or amends in its status line.

An ADR decides a shape, never a number, a string, or an enum value: those are [DECISIONS.md](../../DECISIONS.md) entries, which change without a new record. ADRs 0010, 0014, and 0015 each record one such value, since 0009, 0013, and 0011 had written the value into the record; they stay as they are, and the rule applies from 0020.

| ADR | Title | Status |
|---|---|---|
| [0001](0001-dual-sources-of-truth.md) | Dual sources of truth: temporal attribute values and an append-only case history | Accepted |
| [0002](0002-pure-engine-verification-on-save.md) | Case engine as a pure package: obligations evaluated, commands previewed, definitions verified on save | Accepted |
| [0003](0003-two-class-write-model.md) | Two-class write model: optimistic soft data, server-authoritative commands | Accepted; its read path superseded by 0012, its undo by 0013 |
| [0004](0004-modular-monolith-on-postgres.md) | Modular monolith on a Postgres backbone, TypeScript everywhere | Accepted |
| [0005](0005-agency-boundary-delivery.md) | Agency-boundary delivery first, built to the FedRAMP High baseline | Accepted; its model gateway read through 0009 |
| [0006](0006-ports-and-adapters-deployment-profiles.md) | Ports and adapters for every environment-varying dependency, selected by deployment profile | Accepted |
| [0007](0007-dependency-doctrine.md) | Dependency doctrine: four reasons to import, otherwise roll a bounded implementation | Accepted |
| [0008](0008-authorization-in-row-level-security.md) | Row visibility is enforced in Postgres row-level security; no external authorization service | Accepted |
| [0009](0009-model-gateway.md) | Model calls without a gateway service: provider adapters in process, egress by the profile, the blind sample as the gate | Accepted; its refusal bullet superseded by 0010, its model-text rule amended by 0017 and 0020 |
| [0010](0010-refusal-reason.md) | A provider's refusal is stored under its own reason | Accepted; supersedes part of 0009 |
| [0011](0011-public-registries.md) | Public registries are read by polled ports and written as the System's own changes | Accepted; amended by 0015 |
| [0012](0012-events-are-the-replication-log.md) | The events table is the replication log | Accepted; supersedes part of 0003; its snooze event line superseded by 0016 |
| [0013](0013-undo-in-a-toast.md) | Undo for soft writes is a toast, and a delete is held until it closes | Accepted; supersedes part of 0003; amended by 0014 |
| [0014](0014-undo-toast-timing-and-place.md) | An undo toast stays eight seconds at the bottom right, and an undo says it was done | Accepted; supersedes part of 0013 |
| [0015](0015-system-start-channel.md) | The System starts a Case on its own channel | Accepted; supersedes part of 0011 |
| [0016](0016-inbox-personal-notification-state.md) | Inbox, personal notification state | Accepted; supersedes part of 0012; amended by 0017 and 0020 |
| [0017](0017-assistant-acts-through-mcp-drafts-what-is-sensitive.md) | The assistant acts through the product's MCP tools as the person, and drafts what is sensitive | Accepted; amends 0009 and 0016; amended by 0018; superseded in part and amended by 0020 |
| [0018](0018-integrations-and-the-extension-platform.md) | Integrations and the extension platform | Accepted; amends 0017; its section 9 settled by 0019; amended by 0020 |
| [0019](0019-api-versioning.md) | API versioning | Accepted; settles part of 0018 |
| [0020](0020-people-and-agents-decide-under-rules-the-record-proves.md) | People and Agents decide under rules, and the record proves who did what | Accepted; supersedes part of 0017; amends 0009, 0016, 0017, and 0018 |
