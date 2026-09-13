# ADR 0004 — Modular monolith on a Postgres backbone, TypeScript everywhere

**Status:** Accepted

## Context

Expected scale is under 5,000 users per deployment. The product ships into government boundaries where every infrastructure service is a line item in a security review. The REST OpenAPI document, the MCP tools, and the frontend types generate from one set of definitions.

## Decision

- **Shape:** a modular monolith, one deployable image plus worker processes.
- **Postgres is the backbone:** relational data, temporal history, the case history, the job queue (`FOR UPDATE SKIP LOCKED`), full-text search, vectors. An optional read replica isolates `query-sql`. The allowed-service list stays at compute, managed Postgres, object storage, KMS, and a model endpoint.
- **Language:** TypeScript on Node LTS. The single-schema pipeline (zod → OpenAPI → MCP → client types) needs one language. The risk class is logic, not memory.
- **Guardrails:** FIPS-capable distroless images; the engine stays pure so it can leave the monolith; CPU-bound work (verification, PDF rendering, imports) runs in workers.

## Alternatives considered

- **Microservices** — rejected: N services × M boundaries multiplies the authorization and operations surface for scale that does not need independent scaling.
- **Dedicated infrastructure per concern (Redis, Elasticsearch, a vector database)** — rejected: each is another allowed-service line and another credential an agency team must operate.
- **Go or Rust** — rejected: breaks the single-schema pipeline for performance the scale does not require.
- **Serverless** — rejected: cold starts and connection pooling against Postgres; worse story for self-contained boundary installs.

## Consequences

- One image to build, scan, and hand to an agency; one runbook.
- Components cannot scale independently; the fix is extraction, which the package boundaries and ports keep possible.
- Postgres is a single point of contention; the read replica is the first mitigation.
- Module boundaries erode without enforcement; lint keeps the package boundaries real.
- One language means one supply chain to audit.
