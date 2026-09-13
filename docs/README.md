# Documentation

Specifications are authoritative over code. The first six depend on each other in order.

| Document | Settles |
|---|---|
| [Glossary](glossary.md) | user-facing nouns; engine words that never reach a user |
| [Data model](data-model.md) | entities, temporal Attribute values, the firing log, grants |
| [Process definition](process-definition.md) | the authored schema; execution and verification (internal); versioning |
| [Tenancy and authorization](tenancy-and-authorization.md) | Organization tree, Roles, Shares, row-level security |
| [Audit package](audit-package.md) | PDF sections, JSON and CSV bundle, determinism |
| [API and MCP surface](api-surface.md) | conventions, registry, operations with tiers and phases, events |
| [Product principles](product-principles.md) | usability rules a change is checked against |
| [Security](security.md) | product-specific threats and controls; audit log; immutability test |
| [Deployment profiles](deployment-profiles.md) | adapters and allowed services per shape; the profile file |
| [Phase 1 plan](phase-1-plan.md) | work packages and acceptance criteria mapped to tests |

Architecture decisions: [adr/](adr/README.md). Smaller choices: [DECISIONS.md](../DECISIONS.md). Owner questions: [OPEN_QUESTIONS.md](../OPEN_QUESTIONS.md).
