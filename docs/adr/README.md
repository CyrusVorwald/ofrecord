# Architecture Decision Records

A note on emphasis: these records skew toward audit-grade constraints because ADRs document constraints, and this system's binding constraints are audit-shaped. The product's focus is usability — fast, clear, low-friction operation of review processes. The architecture exists to make audit properties structural (built once, then invisible) so that product attention goes to how the system feels to operate. Auditability is the floor; usability is the product.

Significant, hard-to-reverse architectural decisions, one record each. `DECISIONS.md` at the repo root remains the running journal for all choices; a journal entry graduates to an ADR when it constrains future work broadly enough that someone will need the full rationale years from now.

## Format

Records use the Nygard format (Context / Decision / Consequences) extended with one section borrowed from MADR: **Alternatives considered** — each rejected option with its rejection reason, one line each. Full MADR's driver matrices and pros/cons scoring are omitted: these records document decisions already made under known constraints, and prose stays on one page.

Rules of the house:

- One page. Context contains only what is needed to understand the decision. Each record is self-contained; requirements are stated as the system's requirements, not cited to external documents.
- Decisions are declarative statements, not discussion.
- Consequences include the genuinely negative ones.
- Files are `NNNN-kebab-case-slug.md`, numbered consecutively.

## Status lifecycle

`Proposed` → `Accepted` → `Superseded by ADR-NNNN` (or `Deprecated` when no successor exists). Accepted ADRs are immutable except for their status line: to change a decision, write a new ADR and mark the old one superseded. Where an ADR distinguishes commitments from current intent (ADR 0003's sync vendors, ADR 0006's providers, ADR 0007's package ledger), intent may change without superseding the ADR.

## Index

| ADR | Title | Status |
|---|---|---|
| [0001](0001-dual-sources-of-truth.md) | Dual sources of truth: temporal attribute values and an append-only firing log | Accepted 2026-09-12 |
| [0002](0002-pure-engine-verification-on-save.md) | Workflow engine as a pure package with verification-on-save | Accepted 2026-09-12 |
| [0003](0003-two-class-write-model.md) | Two-class write model: optimistic soft data, server-authoritative firings | Accepted 2026-09-12 |
| [0004](0004-modular-monolith-on-postgres.md) | Modular monolith on a Postgres backbone, TypeScript everywhere | Accepted 2026-09-12 |
| [0005](0005-agency-boundary-delivery.md) | Agency-boundary delivery: single-tenant installs in the customer's cloud, no FedRAMP | Accepted 2026-08-30 |
| [0006](0006-ports-and-adapters-deployment-profiles.md) | Ports and adapters for every environment-varying dependency, selected by deployment profile | Accepted 2026-09-12 |
| [0007](0007-dependency-doctrine.md) | Dependency doctrine: four reasons to import, otherwise roll a bounded implementation | Accepted 2026-09-12 |
