# Documentation

Specifications are authoritative over code. New here: read the repository README, then the glossary, the process definition, and the Case model; the rest as needed. The first eight below depend on each other in order.

| Document | Settles |
|---|---|
| [Glossary](glossary.md) | user-facing nouns; the words that never reach a user |
| [Data model](data-model.md) | entities, temporal Attribute values, the case history, grants |
| [Process definition](process-definition.md) | the authored template: Requirements, satisfaction rules, Milestones, impact policy; verification; versioning |
| [Case model](case-model.md) | how a live Case is evaluated and changed: commands with preview, Decisions, impact, authority; the execution core |
| [Client architecture](client-architecture.md) | read path, the two write paths, pending-state rules, what keeps Phase 3 replication additive |
| [Documents](documents.md) | Document, Version, Rendition, document type, sources; processing states; binding Versions to Cases; document requirements |
| [Tenancy and authorization](tenancy-and-authorization.md) | Organization tree, Roles, Shares, row-level security |
| [Audit package](audit-package.md) | PDF sections, JSON and CSV bundle, determinism |
| [API and MCP surface](api-surface.md) | conventions, registry, operations with tiers and phases, events |
| [Product principles](product-principles.md) | usability rules a change is checked against |
| [Security](security.md) | product-specific threats and controls; audit log; immutability test |
| [Deployment profiles](deployment-profiles.md) | adapters and allowed services per shape; the profile file |
| [Assisted submission](assisted-submission.md) | Checks a Process author attaches to Forms, document types, and Requirements: the dial and the profile ceiling, stored runs, Return asks, scoring against what people decided, the model port's typed decisions |
| [Subrecipient monitoring](subrecipient-monitoring.md) | the first Phase 2 templates, Subaward monitoring and Single audit follow-up under 2 CFR 200.332: the processes as a pass-through runs them, the rule tables, the clocks, the Policies, the Checks, what they do without, the sample package and demo, and the acceptance criteria |
| [Roadmap](roadmap.md) | later-phase capabilities, one line each, with the requirements they must keep |
| [Backlog](backlog.md) | what the shipped plans left, ranked, each with what brings it forward; code items and test debt |

A slice of work is built from a plan of its own, `docs/<slice>-plan.md`, which names its work packages, their order, and the tests that prove each (`CLAUDE.md`, Working loop). When the slice ships, what is still true moves into these specifications, its decisions into `DECISIONS.md`, and what it left into the backlog, and the plan is deleted.

Architecture decisions: [adr/](adr/README.md). Research and the original brief: [research/](research/). Smaller choices: [DECISIONS.md](../DECISIONS.md). Open questions: [OPEN_QUESTIONS.md](../OPEN_QUESTIONS.md).
