# Architecture decision records

Format: Context, Decision, Alternatives considered, Consequences. A record states the decision as it stands. It changes by an edit that says in its status line what changed and when; the repository's history keeps every earlier version.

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

## The restructure of 2026-10-13

Twenty records were written between 2026-10-09 and 2026-10-13. On 2026-10-13 they were restructured into the sixteen above. No decision the owner made changed.

- Four records existed only to change another, and joined it: 0010 into 0009, 0013 into 0003, 0014 into 0003 with its values in DECISIONS.md, and 0015 into 0011.
- 0020 rewrote most of 0017 and could not be read without it, so the two are one record, 0017. Its section on the workspace answers a question of its own and became 0021.
- A rule that several records stated is now stated once, in the record that owns it. Three records gathered rules from others: who reads the change feed (0012), the allowed-service list (0006), and who acts as whom (0017).
- What was not a decision moved out: values to DECISIONS.md, spec detail to the specifications, build order to the roadmap, and open questions to OPEN_QUESTIONS.md and the [backlog](../backlog.md).
- Where the originals disagreed with each other or with the specifications, the later record or the specification prevailed, and the record's status line says what changed.

A surviving number keeps its record, so a citation of it still points at the same question. The retired numbers:

| Retired | Title | Now in |
|---|---|---|
| 0010 | A provider's refusal is stored under its own reason | [ADR 0009](0009-model-gateway.md), section 2; the reason's name in DECISIONS.md |
| 0013 | Undo for soft writes is a toast, and a delete is held until it closes | [ADR 0003](0003-two-class-write-model.md), sections 5 to 7; the toast in [client architecture](../client-architecture.md), Toasts and undo |
| 0014 | An undo toast stays eight seconds at the bottom right, and an undo says it was done | DECISIONS.md, the window and "Undone"; [client architecture](../client-architecture.md), Toasts and undo |
| 0015 | The System starts a Case on its own channel | [ADR 0011](0011-public-registries.md), section 5; the channel's name in DECISIONS.md |
| 0020 | People and Agents decide under rules, and the record proves who did what | [ADR 0017](0017-people-and-agents-decide.md); the workspace in [ADR 0021](0021-the-workspace.md); an Agent's own Decision reopening in [ADR 0002](0002-pure-engine-verification-on-save.md), section 5; boundary installs in [ADR 0005](0005-agency-boundary-delivery.md), section 7; the test in the [README](../../README.md) and the [product principles](../product-principles.md); the phasing in the [roadmap](../roadmap.md) |

[The consolidation map](consolidation-map.md) lists all 567 decisions the twenty records held, by original record, with where each one is now and why. The originals themselves are in the repository's history at commit `b831115`.
