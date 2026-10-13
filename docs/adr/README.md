# Architecture decision records

Format: Context, Decision, Alternatives considered, Consequences. An accepted record changes only by a later record, or by an edit that names in its status line what it supersedes or amends. Each section gives the date its decision was first accepted.

An ADR decides a shape, never a number, a string, or an enum value: those are [DECISIONS.md](../../DECISIONS.md) entries, which change without a new record. The rule applies to every record.

The twenty records written between 2026-09-12 and 2026-10-13 were consolidated on 2026-10-13 into the eight below. Each keeps the lowest number of the records it absorbed, so a reference to a surviving number still points at the same decisions. The originals are in the repository's history; the second table says where each one's decisions now sit.

| ADR | Title | Consolidates |
|---|---|---|
| [0001](0001-data-and-history.md) | Data and history: temporal values, an append-only case history, and visibility in row-level security | 0001, 0008 |
| [0002](0002-architecture.md) | Architecture: a modular monolith on Postgres, a pure engine, ports and adapters by deployment profile, and the dependency doctrine | 0002, 0004, 0006, 0007 |
| [0003](0003-writes-sync-and-undo.md) | Writes, sync, and undo: soft data and commands, the events table as the replication log, and undo in a toast | 0003, 0012, 0013, 0014 |
| [0005](0005-agency-boundary-delivery.md) | Agency-boundary delivery first, built to the FedRAMP High baseline | 0005 |
| [0009](0009-models-and-checks.md) | Models and Checks: provider adapters in process, egress by the profile, the blind sample as the gate, and refusals stored as such | 0009, 0010 |
| [0011](0011-integrations-and-the-api.md) | Integrations and the API: public registries, Apps and events, chat approvals, MCP, and API versioning | 0011, 0015, 0018, 0019 |
| [0016](0016-inbox-personal-notification-state.md) | Inbox, personal notification state | 0016 |
| [0017](0017-people-and-agents-decide.md) | People and Agents decide under rules, and the record proves who did what | 0017, 0020 |

## Where the earlier records went

| Earlier ADR | Title | Now in |
|---|---|---|
| 0001 | Dual sources of truth: temporal attribute values and an append-only case history | [ADR 0001](0001-data-and-history.md), section 1 |
| 0002 | Case engine as a pure package: obligations evaluated, commands previewed, definitions verified on save | [ADR 0002](0002-architecture.md), sections 3, 4 |
| 0003 | Two-class write model: optimistic soft data, server-authoritative commands | [ADR 0003](0003-writes-sync-and-undo.md), sections 1, 2, 7 |
| 0004 | Modular monolith on a Postgres backbone, TypeScript everywhere | [ADR 0002](0002-architecture.md), sections 1, 2, 3, 4 |
| 0005 | Agency-boundary delivery first, built to the FedRAMP High baseline | [ADR 0005](0005-agency-boundary-delivery.md), sections 1, 2, 3, 4 |
| 0006 | Ports and adapters for every environment-varying dependency, selected by deployment profile | [ADR 0002](0002-architecture.md), sections 5, 6 |
| 0007 | Dependency doctrine: four reasons to import, otherwise roll a bounded implementation | [ADR 0002](0002-architecture.md), sections 7, 8 |
| 0008 | Row visibility is enforced in Postgres row-level security; no external authorization service | [ADR 0001](0001-data-and-history.md), section 2 |
| 0009 | Model calls without a gateway service: provider adapters in process, egress by the profile, the blind sample as the gate | [ADR 0009](0009-models-and-checks.md), sections 1, 2, 3, 4, 5, 6, 7, 8, 9 |
| 0010 | A provider's refusal is stored under its own reason | [ADR 0009](0009-models-and-checks.md), section 5 |
| 0011 | Public registries are read by polled ports and written as the System's own changes | [ADR 0011](0011-integrations-and-the-api.md), sections 1, 16 |
| 0012 | The events table is the replication log | [ADR 0003](0003-writes-sync-and-undo.md), sections 3, 4, 5 |
| 0013 | Undo for soft writes is a toast, and a delete is held until it closes | [ADR 0003](0003-writes-sync-and-undo.md), sections 2, 6, 7 |
| 0014 | An undo toast stays eight seconds at the bottom right, and an undo says it was done | [ADR 0003](0003-writes-sync-and-undo.md), sections 6, 7 |
| 0015 | The System starts a Case on its own channel | [ADR 0011](0011-integrations-and-the-api.md), section 1 |
| 0016 | Inbox, personal notification state | [ADR 0016](0016-inbox-personal-notification-state.md), sections 1, 2, 3, 4, 5, 6, 7, 8 |
| 0017 | The assistant acts through the product's MCP tools as the person, and drafts what is sensitive | [ADR 0017](0017-people-and-agents-decide.md), sections 2, 3, 4, 5, 6, 7, 8, 9, 10, 16, 18 |
| 0018 | Integrations and the extension platform | [ADR 0011](0011-integrations-and-the-api.md), sections 2, 3, 4, 5, 6, 7, 8, 14, 15, 16 |
| 0019 | API versioning | [ADR 0011](0011-integrations-and-the-api.md), sections 4, 7, 8, 9, 10, 11, 12, 13, 15, 16 |
| 0020 | People and Agents decide under rules, and the record proves who did what | [ADR 0017](0017-people-and-agents-decide.md), sections 1, 2, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18 |
