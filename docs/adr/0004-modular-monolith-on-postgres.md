# ADR 0004 — Modular monolith on a Postgres backbone, TypeScript everywhere

**Status:** Accepted, 2026-09-12

## Context

Stated scale is under 5,000 users per deployment. The product ships into government boundaries where every infrastructure service on the allowed-service list is a line item in someone's security review; the allowed-service list is documented per deployment shape, and components are chosen for clear FedRAMP/IL5 paths. The REST OpenAPI spec and the MCP tools generate from the same definitions; this decision extends that pipeline to frontend types.

## Decision

- **Shape:** a modular monolith — one deployable image plus worker processes. No service mesh, no per-domain deployables.
- **Postgres is the backbone.** It carries relational data, temporal attribute history, the append-only firing log, the job queue (`FOR UPDATE SKIP LOCKED`), full-text search, and vectors (pgvector). An optional read replica exists solely to isolate `query-sql`. The per-boundary allowed-service list stays minimal: compute, managed Postgres, object storage, KMS, model endpoint.
- **Language:** TypeScript everywhere (Node LTS). The single-schema pipeline — zod → OpenAPI → MCP tools → frontend types — is load-bearing, and one language keeps it in sync without cross-language codegen. The system's risk class is logic, not memory; the stated scale nullifies Go/Rust runtime arguments.
- **Guardrails:** FIPS-capable distroless base images; the engine stays pure (ADR 0002) so it can leave the monolith if ever needed; CPU-bound work (verification, PDF rendering, imports) runs in worker processes, never on the request path.

## Alternatives considered

- **Microservices** — rejected: N services × M deployment boundaries multiplies the ATO and operations surface, and nothing at this scale needs independent scaling.
- **Dedicated infrastructure per concern (Redis/SQS for jobs, Elasticsearch for search, a vector database)** — rejected: each is another allowed-service line, another credential, another thing an agency's cloud team must operate; Postgres does all three adequately at this scale.
- **Go or Rust for the engine/API** — rejected: breaks the single-schema pipeline and splits the codebase, for performance the stated scale does not require.
- **Serverless/function-per-endpoint** — rejected: cold-start and connection-pooling friction against Postgres, and a worse story for self-contained boundary installs.

## Consequences

- One image to build, scan, SBOM, and hand to an agency; one runbook.
- Negative: components cannot scale independently. If search or queue load ever outgrows the shared instance, the fix is extraction — the module boundaries and the ports layer (ADR 0006) exist to keep that possible.
- Negative: Postgres is a single point of contention; queue polling, FTS, and vector queries compete with transactional load. The first mitigation is the read replica; the second is extraction.
- Negative: module boundaries erode without enforcement; the package boundaries inside the repo (`engine`, `ports`, `adapters`, service layer) must be kept real (no cross-imports).
- One language means one supply chain to audit (see ADR 0007) — and one ecosystem's weaknesses.
