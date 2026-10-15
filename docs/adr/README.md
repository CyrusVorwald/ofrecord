# Architecture decision records

Format: Context, Decision, Alternatives considered, Consequences. A record states the decision as it stands. While OfRecord is pre-production, a record changes by being edited, not by a superseding record; the repository's history keeps every earlier version. Once a release runs in production, a decision that changes gets a new record that names what it supersedes.

An ADR decides a shape, never a number, a string, or an enum value: those are [DECISIONS.md](../../DECISIONS.md) entries, which change without editing a record. Spec detail lives in the [specifications](../README.md), build order in the [roadmap](../roadmap.md), and questions only the owner can answer in [OPEN_QUESTIONS.md](../../OPEN_QUESTIONS.md).

Each decision is stated once, in the record whose question it answers. Another record that depends on it cites it, as "a command ([ADR 0002](0002-pure-engine-verification-on-save.md), section 4)". `pnpm adr-citations` holds every citation in the repository to a record that exists, a section that exists, and a title as the record gives it.

| ADR | Title | The question it answers |
|---|---|---|
| [0001](0001-dual-sources-of-truth.md) | Data history and case history | Where does the truth about past data and past process live, and how is it kept unalterable and readable as of any instant? |
| [0002](0002-pure-engine-verification-on-save.md) | The case engine: obligations, commands with a preview, verification on save | What is the engine, how does a Case change, and who may satisfy a Requirement, a fixed rule included? |
| [0003](0003-two-class-write-model.md) | Writes: soft data, commands, and undo | Which writes may the client show before the server confirms them, which must wait, and what does undo mean? |
| [0004](0004-modular-monolith-on-postgres.md) | A modular monolith on Postgres, in TypeScript, with one registry | What is the system built and shipped as, on what, and through which single route? |
| [0005](0005-agency-boundary-delivery.md) | Agency-boundary delivery, built to FedRAMP High | In what order does OfRecord reach federal customers, and what must hold inside a customer's boundary? |
| [0006](0006-ports-and-adapters-deployment-profiles.md) | Ports, adapters, and the deployment profile | How does one codebase run in every shape: which adapter serves each port, and which hosts the API may reach? |
| [0007](0007-dependency-doctrine.md) | Dependency doctrine | When may the product take a runtime dependency, and what gates every import? |
| [0008](0008-authorization-in-row-level-security.md) | Row visibility is enforced in Postgres row-level security; no external authorization service | Where is authorization enforced, and is there an authorization service? |
| [0009](0009-model-gateway.md) | Model calls without a gateway service: provider adapters in process, the blind sample as the gate | How does the product call models and speech-to-text, and when may a model's answer hold or decide? |
| [0010](0010-public-registries.md) | Public registries and the System's own changes | How does a registry's fact reach a Case, and what may the System do with it? |
| [0011](0011-events-are-the-replication-log.md) | The change feed: the events table is the replication log | What is the one ordered feed of changes, who may read which event, and how does each reader get it? |
| [0012](0012-inbox-personal-notification-state.md) | Inbox, personal notification state | Where does a person's own state over their notices live, and who reads a notice? |
| [0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md) | The assistant and outside clients act as the person and draft what is sensitive | When a person, the assistant, an outside client, or a press on a card acts, as whom is it recorded, what may it do by itself, what waits for a person, and what must the record keep? |
| [0014](0014-integrations-and-the-extension-platform.md) | Integrations and the extension platform | How do outside systems and surfaces act on OfRecord and hear from it? |
| [0015](0015-api-versioning.md) | API versioning | How does the public API change over time, so old clients keep working, new clients fail loudly, and meaning never varies by client? |
| [0016](0016-the-workspace.md) | The workspace: references pinned to versions, replayable questions, working text | How do writing, citing, and finding live inside a Case, and how does working text become Evidence? |
| [0017](0017-agents-decide-under-two-keys-and-a-judge.md) | Agents decide reviews and approvals under two keys and a calibrated judge | When may an Agent OfRecord runs decide by itself, what reviews each act before it lands, and what must the record keep to prove it? |
| [0018](0018-meetings.md) | Meetings: one Meeting on a Case, any transcript source, consent before capture | How is a meeting about a Case captured or fetched, transcribed, kept apart from the record until a person adds it, and what must hold before anyone is captured? |

## Former numbers

Until 2026-10-14 the records were numbered 0001 to 0019, and each changed only by a later record that superseded or amended part of it. They were consolidated into the records above and numbered again without gaps. A reference written before then, in a commit message, a pull request, an applied migration's comment, or a baseline's reason, reads through this table. `node tools/adr-renumber.ts --apply` rewrites every reference in a tree that still holds the former records from it, and `pnpm adr-citations` leaves alone only the paths that keep the numbers they were written with: the applied migrations, the baselines' reasons, and the released API snapshots.

A former record that became a section of another is cited as that section. "Sections" lists where each section of a former record that is cited went, as "former → now", and "→ 0002, section 7" for a section that went to another record.

| Former | Former file | Former title | Now | Sections |
|---|---|---|---|---|
| 0001 | `0001-dual-sources-of-truth.md` | Dual sources of truth: temporal attribute values and an append-only case history | [0001](0001-dual-sources-of-truth.md) | |
| 0002 | `0002-pure-engine-verification-on-save.md` | Case engine as a pure package: obligations evaluated, commands previewed, definitions verified on save | [0002](0002-pure-engine-verification-on-save.md) | |
| 0003 | `0003-two-class-write-model.md` | Two-class write model: optimistic soft data, server-authoritative commands | [0003](0003-two-class-write-model.md) | |
| 0004 | `0004-modular-monolith-on-postgres.md` | Modular monolith on a Postgres backbone, TypeScript everywhere | [0004](0004-modular-monolith-on-postgres.md) | |
| 0005 | `0005-agency-boundary-delivery.md` | Agency-boundary delivery first, built to the FedRAMP High baseline | [0005](0005-agency-boundary-delivery.md) | |
| 0006 | `0006-ports-and-adapters-deployment-profiles.md` | Ports and adapters for every environment-varying dependency, selected by deployment profile | [0006](0006-ports-and-adapters-deployment-profiles.md) | |
| 0007 | `0007-dependency-doctrine.md` | Dependency doctrine: four reasons to import, otherwise roll a bounded implementation | [0007](0007-dependency-doctrine.md) | |
| 0008 | `0008-authorization-in-row-level-security.md` | Row visibility is enforced in Postgres row-level security; no external authorization service | [0008](0008-authorization-in-row-level-security.md) | |
| 0009 | `0009-model-gateway.md` | Model calls without a gateway service: provider adapters in process, egress by the profile, the blind sample as the gate | [0009](0009-model-gateway.md) | |
| 0010 | `0010-refusal-reason.md` | A provider's refusal is stored under its own reason | [0009](0009-model-gateway.md), section 2 | |
| 0011 | `0011-public-registries.md` | Public registries are read by polled ports and written as the System's own changes | [0010](0010-public-registries.md) | |
| 0012 | `0012-events-are-the-replication-log.md` | The events table is the replication log | [0011](0011-events-are-the-replication-log.md) | |
| 0013 | `0013-undo-in-a-toast.md` | Undo for soft writes is a toast, and a delete is held until it closes | [0003](0003-two-class-write-model.md), section 5 | |
| 0014 | `0014-undo-toast-timing-and-place.md` | An undo toast stays eight seconds at the bottom right, and an undo says it was done | [0003](0003-two-class-write-model.md), section 5 | |
| 0015 | `0015-system-start-channel.md` | The System starts a Case on its own channel | [0010](0010-public-registries.md), section 8 | |
| 0016 | `0016-inbox-personal-notification-state.md` | Inbox, personal notification state | [0012](0012-inbox-personal-notification-state.md) | |
| 0017 | `0017-assistant-acts-through-mcp-drafts-what-is-sensitive.md` | The assistant acts through the product's MCP tools as the person, and drafts what is sensitive | [0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md) | 1 → 3; 2 → 4; 3 → 6; 4 → 7; 5 → 8; 7 → 9; 9 → 0002, section 7 |
| 0018 | `0018-integrations-and-the-extension-platform.md` | Integrations and the extension platform | [0014](0014-integrations-and-the-extension-platform.md) | 1 → 0013, section 2; 2 → 1; 3 → 3; 4 → 0015, section 10; 5 → 4; 6 → 5; 7 → 6; 9 → 0015 |
| 0019 | `0019-api-versioning.md` | API versioning | [0015](0015-api-versioning.md) | 5 → 7; 6 → 8; 7 → 9; 8 → 10; 9 → 11; 10 → 6 |

Two records are new with the consolidation: [0016](0016-the-workspace.md), the workspace, and [0017](0017-agents-decide-under-two-keys-and-a-judge.md), Agents deciding under two keys and a judge, both from the owner's decisions of 2026-10-13 and 2026-10-14. No former number names them.
