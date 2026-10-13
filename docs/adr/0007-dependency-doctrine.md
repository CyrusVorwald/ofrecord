# ADR 0007: Dependency doctrine

**Status:** Accepted 2026-10-09. Restructured 2026-10-13: its list of planned in-house builds moved to the records that decide each, and the license list to [DECISIONS.md](../../DECISIONS.md); "Runs log prompts verbatim" gave way to [ADR 0017](0017-people-and-agents-decide.md), section 14.

## Context

Every release ships an SBOM into customer security reviews ([deployment profiles](../deployment-profiles.md), Deployment kit (boundary shapes)). Every transitive dependency is scan noise, supply-chain surface, and a potential unpatched liability. For example, SheetJS's npm distribution froze in 2022 with unpatched HIGH vulnerabilities. Yet hand-rolling the wrong things, parsers for hostile input, is worse than importing them.

## Decision

### 1. Four reasons to import

A runtime dependency is imported only when it is one of these:

1. **Adversarial-input parsing**: code that must survive hostile bytes, such as MIME, XLSX, crypto, and OIDC.
2. **OS-scale software**: infrastructure with its own ecosystem gravity, such as the Postgres driver and a browser engine.
3. **Official SDKs of moving specs**, where tracking the spec is the vendor's job, such as the MCP SDK and cloud auth.
4. **Winner-class adoption**: a de facto standard whose ubiquity is the audit answer, such as zod, React, and the TanStack libraries.

### 2. Otherwise, a bounded in-house implementation

Everything else is a bounded in-house implementation: study the reference, port its tests, and implement the subset needed.

Each such build is decided with its subject. Examples are the job queue and the registry ([ADR 0004](0004-modular-monolith-on-postgres.md), sections 4 and 6), webhook delivery ([ADR 0018](0018-integrations-and-the-extension-platform.md), section 2), the Run loop ([ADR 0017](0017-people-and-agents-decide.md), section 10), and the UUIDv7 generator and the ZIP and CSV writers ([DECISIONS.md](../../DECISIONS.md), the entries on them).

### 3. Gates on every import

Every import passes these gates:

- **Permissive licenses only**, checked in CI over the installed production tree. An exception is recorded and pinned to a package and its license string. The allow-list and the exceptions are values in [DECISIONS.md](../../DECISIONS.md), the entry on values the ADRs stated until they were consolidated. The check also reads the whole installed tree, with the development exceptions pinned per package (DECISIONS.md, the entry on development imports for the code quality gates).
- **The whole transitive tree is weighed**, not the top-level package.
- **The tree's size is baselined**, so growth is a recorded decision.
- **Versions are pinned.**
- **Majors of fast-moving SDKs are upgraded deliberately.**

Each import is recorded in [DECISIONS.md](../../DECISIONS.md) with its reason.

## Alternatives considered

- **Import freely, audit later**, rejected: SBOM noise and abandonware risk compound per boundary customer.
- **Zero dependencies**, rejected: adversarial-input parsing is where fresh code is most dangerous.
- **Forking libraries into the monorepo**, rejected: all the maintenance, none of the upstream.

## Consequences

- The runtime tree stays small enough to read and defend in a security review.
- Engineering time goes into infrastructure others get free, and rolled code can harbor bugs. Ported reference tests mitigate this.
- Some best-in-class tools are excluded on license or tree size, regardless of quality.
