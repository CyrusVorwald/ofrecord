# Documentation

Specifications are authoritative over code. New here: read the repository README, then the glossary, the process definition, and the Case model; the rest as needed. The first eight below depend on each other in order.

| Document | Settles |
|---|---|
| [Glossary](glossary.md) | user-facing nouns; the words that never reach a user |
| [Data model](data-model.md) | entities, temporal Attribute values, the case history, grants |
| [Process definition](process-definition.md) | the authored template: Requirements, satisfaction rules, Milestones, impact policy; verification; versioning |
| [Case model](case-model.md) | how a live Case is evaluated and changed: commands with preview, Decisions, impact, authority; the execution core |
| [Client architecture](client-architecture.md) | read path, the two write paths, pending-state rules, what keeps Phase 3 replication additive; each screen's behaviour in its own file under [client/](client/) |
| [Documents](documents.md) | Document, Version, Rendition, document type, sources; processing states; binding Versions to Cases; document requirements |
| [Tenancy and authorization](tenancy-and-authorization.md) | Organization tree, Roles, Shares, row-level security |
| [Audit package](audit-package.md) | PDF sections, JSON and CSV bundle, determinism |
| [API and MCP surface](api-surface.md) | conventions, registry, operations with tiers and phases, events |
| [Product principles](product-principles.md) | usability rules a change is checked against |
| [Interaction standard](interaction-standard.md) | how every screen behaves: containers, stability, effort, input, feedback, keys, copy, visual language, phone, accessibility; each rule with its check, and the checklist every parity review fills in |
| [Security](security.md) | product-specific threats and controls; audit log; immutability test |
| [Deployment profiles](deployment-profiles.md) | adapters and allowed services per shape; the profile file |
| [Assisted submission](assisted-submission.md) | Checks a Process author attaches to Forms, document types, and Requirements: the dial and the profile ceiling, stored runs, Return asks, scoring against what people decided, the model port's typed decisions |
| [Assisted submission plan](assisted-submission-plan.md) | the slice's work packages, their order, and the tests that prove each |
| [Phase 1 plan](phase-1-plan.md) | work packages and acceptance criteria mapped to tests |
| [Core depth plan](core-depth-plan.md) | Phase 2's engine and Case model work: deadlines from a fact, escalation, rule tables, vetoes, claim, `reopen-case`, Conditions, delegation, and reads across Cases; its work packages, their order, and the tests that prove each |
| [Subrecipient monitoring plan](subrecipient-monitoring-plan.md) | the first Phase 2 templates, Subaward monitoring and Single audit follow-up under 2 CFR 200.332: the processes as a pass-through runs them, the rule tables, the clocks, the Checks, the sample package, their work packages, and the tests that prove each |
| [Public records plan](public-records-plan.md) | the audit filings port and its FAC adapter, the Project's single audit watch, the facts the System sets on the registry's channel, and the System starting a subrecipient's next Audit year when its fiscal year ends; its work packages and the tests that prove each |
| [External Participants plan](external-participants-plan.md) | a subrecipient's own person acting from an emailed link without a seat or a sign-in: who they are, how a Requirement asks them, what their page shows, the templates asking the subrecipient directly; its work packages and the reference teardown that precedes the screens |
| [Roadmap](roadmap.md) | later-phase capabilities, one line each, with the requirements they must keep |
| [Backlog](backlog.md) | what the shipped plans left, ranked, each with what brings it forward; code items and test debt |

Architecture decisions: [adr/](adr/README.md). Research and the original brief: [research/](research/). Smaller choices: [DECISIONS.md](../DECISIONS.md). Open questions: [OPEN_QUESTIONS.md](../OPEN_QUESTIONS.md).
