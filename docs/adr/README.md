# Architecture decision records

Format: Context, Decision, Alternatives considered, Consequences. A record states the decision as it stands and changes by being edited; the repository's history keeps every earlier version.

An ADR decides a shape, never a number, a string, or an enum value: those are [DECISIONS.md](../../DECISIONS.md) entries, which change without editing a record. Spec detail lives in the [specifications](../README.md), build order in the [roadmap](../roadmap.md), and questions only the owner can answer in [OPEN_QUESTIONS.md](../../OPEN_QUESTIONS.md).

Each decision is stated once, in the record whose question it answers. Another record that depends on it cites it, as "a command ([ADR 0002](0002-pure-engine-verification-on-save.md))".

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
| [0009](0009-model-gateway.md) | Model calls without a gateway service: provider adapters in process, the blind sample as the gate | How does the product call models, and when may a model's answer hold or decide? |
| [0011](0011-public-registries.md) | Public registries and the System's own changes | How does a registry's fact reach a Case, and what may the System do with it? |
| [0012](0012-events-are-the-replication-log.md) | The change feed: the events table is the replication log | What is the one ordered feed of changes, who may read which event, and how does each reader get it? |
| [0016](0016-inbox-personal-notification-state.md) | Inbox, personal notification state | Where does a person's own state over their notices live, and who reads a notice? |
| [0017](0017-people-and-agents-decide.md) | People and Agents decide under rules the record proves | When the assistant, an outside client, a press on a card, or an Agent acts, as whom is it recorded, what may it do by itself, what waits for a person, and what must the record keep? |
| [0018](0018-integrations-and-the-extension-platform.md) | Integrations and the extension platform | How do outside systems and surfaces act on OfRecord and hear from it? |
| [0019](0019-api-versioning.md) | API versioning | How does the public API change over time, so old clients keep working, new clients fail loudly, and meaning never varies by client? |
| [0021](0021-the-workspace.md) | The workspace: references pinned to versions, replayable questions, working text | How do writing, citing, and finding live inside a Case, and how does working text become Evidence? |

