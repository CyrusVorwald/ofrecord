# Documentation

Specifications are written before code and are authoritative over it. Read them in this order the first time; the first six depend on each other in sequence.

| Document | What it settles |
|---|---|
| [Glossary](glossary.md) | Every user-facing noun, and the engine words that must never reach a user |
| [Data model](data-model.md) | Entities, fields, tenancy columns, the temporal rules for Attribute values, the firing log, and the grants that make them immutable |
| [Process definition](process-definition.md) | The schema users author, how it executes and is verified (internal), the findings catalog, versioning and migration |
| [Tenancy and authorization](tenancy-and-authorization.md) | Organization tree with two edge kinds, Projects, Roles and permissions, Shares, row-level security, the monitoring isolation test |
| [Audit package](audit-package.md) | The PDF section order and the JSON and CSV bundle, and the determinism rules |
| [API and MCP surface](api-surface.md) | REST conventions, the shared registry, the operation catalog with safety tiers, the event catalog |
| [Product principles](product-principles.md) | Usability rules a pull request is checked against; the surface matrix |
| [Security](security.md) | Assets, trust boundaries, threats and controls, the application audit log, the immutability test |
| [Deployment profiles](deployment-profiles.md) | Ports and adapters per shape, allowed-service lists, the profile file |
| [Phase 1 plan](phase-1-plan.md) | Work packages in order and the acceptance criteria mapped to tests |

Architecture decisions: [docs/adr/](adr/README.md). Running journal of smaller choices: [DECISIONS.md](../DECISIONS.md). Questions for the product owner: [OPEN_QUESTIONS.md](../OPEN_QUESTIONS.md). Repository conventions: [CLAUDE.md](../CLAUDE.md).
