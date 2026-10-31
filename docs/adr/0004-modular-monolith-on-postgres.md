# ADR 0004: A modular monolith on Postgres, in TypeScript, with one registry

## Context

The product ships into government boundaries where every infrastructure service is a line item in a security review ([ADR 0005](0005-agency-boundary-delivery.md)). The services each shape may use are listed, and adding one is a recorded decision ([ADR 0006](0006-ports-and-adapters-deployment-profiles.md); [deployment profiles](../deployment-profiles.md), Allowed services). At the scale expected per deployment, no component needs to scale apart from the others; the figure and its reason are a value in [DECISIONS.md](../../DECISIONS.md), the entry on Values the ADRs rely on. Three surfaces describe the same operations: the REST API's OpenAPI document, the MCP tools, and the web app's types.

## Decision

### 1. A modular monolith

OfRecord is a modular monolith: one application whose modules are separated by package boundaries, not by network hops. It is not a set of microservices and not serverless functions.

### 2. One API image, and a worker image for PDF rendering

The product ships as one API image, which runs one kind of process. That process serves the API, the event stream, the emailed pages, and the built web app, and runs the jobs worker ([client architecture](../client-architecture.md), Server). PDF rendering is packaged in a separate worker image; until that packaging (Phase 4), the jobs worker in the API process renders it.

The API image is FIPS-capable and distroless. The PDF worker image is the exception: it is not distroless. [Deployment profiles](../deployment-profiles.md), Ports and adapters, gives its base and why the FIPS posture rests on the API image and the database driver, not on it. FIPS-validated cryptography as part of the High baseline is [ADR 0005](0005-agency-boundary-delivery.md)'s.

### 3. What runs where

CPU-bound work runs off the request path, except verification:

- **Verification runs in the request**, on save, since it is structural and fast ([ADR 0002](0002-pure-engine-verification-on-save.md), section 8; [process definition](../process-definition.md), Verification).
- **PDF rendering runs in the worker image** once it is packaged, and in the jobs worker until then (section 2).
- **A PDF's text is parsed in a worker thread** with memory, time, byte, and page limits ([documents](../documents.md), Processing).
- **Long work runs as jobs** on the queue (section 4), such as extracting a Version's text or generating an Audit package. The jobs worker runs inside the API process (section 2).

### 4. Postgres holds every data concern

Postgres is the backbone. Relational data, temporal history and the case history ([ADR 0001](0001-dual-sources-of-truth.md)), and the job queue live in it, not in dedicated infrastructure per concern. Full-text search and vectors go to Postgres too when they are built, not to a service of their own. Neither is built yet: Case search compares the stored title ([DECISIONS.md](../../DECISIONS.md), the entry on Case search comparing the stored title without a trigram index), and embeddings are a planned kind of Rendition ([data model](../data-model.md), `renditions`).

The job queue is a Postgres table claimed with `FOR UPDATE SKIP LOCKED`, not a queue service. It is built in house under [ADR 0007](0007-dependency-doctrine.md). Its lease holder and key, and the libraries rejected for it, are [DECISIONS.md](../../DECISIONS.md)'s.

### 5. TypeScript on Node LTS

The whole product is written in TypeScript on Node LTS. The single-schema pipeline (section 6) needs one language, and the risk class is logic, not memory.

### 6. One registry

One set of zod definitions, the operation contracts in `packages/schemas`, is the single source from which the build generates the REST router, the OpenAPI document, the MCP tool list, and the client types ([API surface](../api-surface.md), One registry, three outputs). The registry is built in house under [ADR 0007](0007-dependency-doctrine.md).

One registry serves every surface: the web app, REST and MCP clients, and every integration call its operations. No route of the API exists outside it, other than the OpenAPI document it generates, the event stream of the change feed ([ADR 0011](0011-events-are-the-replication-log.md)), and a streaming binding of a registry operation, which sits under `/api` beside its operation and runs it through the registry (amended 2026-10-28, quality api A-19): the assistant's followed turn runs `ask-assistant` or `draft-case-brief`, and its reattach and stop routes name that turn, never another write. The emailed pages, and the endpoints that take another platform's requests ([ADR 0014](0014-integrations-and-the-extension-platform.md), section 3), sit beside the API, not inside it.

When a non-person makes a write a person could make, it goes through the same operation a person uses, with no private write path. [ADR 0010](0010-public-registries.md), section 3, applies this to the System's registry job, and [ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 2, says as whom each caller is recorded and what it may do by itself. The rule does not put every System write in the registry: the emailed pages' resend and the send job are System writes outside it ([DECISIONS.md](../../DECISIONS.md), the entry on them), and so are notices, re-evaluations, and projection repairs.

### 7. Several processes

A deployment runs that process more than once: Cloud Run and a GKE rolling update start the new revision beside the old on every deploy, and an agency boundary expects more than one replica for redundancy. So state a process keeps in memory must stay correct with several (runtime audit R1-8). Each mechanism is made safe on its own, with its state in Postgres, not by electing one process to hold it:

- a rate limit counts in a table, one upsert per key and window, purged by maintenance, as sign-up already counts;
- a capture token is a hashed row used once before it expires, each Meeting's socket is routed to one process, and a socket that lands elsewhere resumes from the stored watermark;
- the assistant's Stop is written to the database and announced with NOTIFY, which the process running the turn hears; a reattach on another process falls back to the stored conversation, and each person's running turns are counted from stored ones;
- the jobs worker needs no leader: a claim skips locked rows and holds a lease, and maintenance takes a try-lock.

Until those land, a deployment runs one API process, and the overlap during a deploy is a known gap; [deployment profiles](../deployment-profiles.md), Processes, names every mechanism it affects. No start-up lock makes a second process wait: it would fail every new revision's health check.

## Alternatives considered

- **Microservices**, rejected: N services times M boundaries multiplies the authorization and operations surface, for scale that does not need independent scaling.
- **Dedicated infrastructure per concern (Redis, Elasticsearch, a vector database)**, rejected: each is another line on the allowed-service list and another credential an agency team must operate.
- **Go or Rust**, rejected: either breaks the single-schema pipeline, for performance the scale does not require.
- **One process enforced by a start-up lock**, rejected: a deploy always overlaps old and new, so a waiting process fails its health check, and the overlap is still not removed.
- **One elected leader holding the in-memory state**, rejected: a request lands on any process, so the others would still need to reach the leader's state, which is what a table already gives.
- **Serverless functions**, rejected: cold starts and connection pooling against Postgres, and a worse story for self-contained boundary installs. Cloud Run is allowed compute: it runs the long-lived API image, not functions ([deployment profiles](../deployment-profiles.md), Allowed services).

## Consequences

- One API image to build, scan, and hand to an agency, beside the PDF worker image; one runbook.
- Components cannot scale independently. The fix is extraction, which the package boundaries and the ports ([ADR 0006](0006-ports-and-adapters-deployment-profiles.md)) keep possible, and for which the engine stays pure ([ADR 0002](0002-pure-engine-verification-on-save.md)).
- Postgres is a single point of contention; the optional read replica is its first relief ([deployment profiles](../deployment-profiles.md), Allowed services).
- Module boundaries erode without enforcement, which lint supplies ([DECISIONS.md](../../DECISIONS.md), the entry on Biome plus `turbo boundaries` instead of ESLint).
- One language means one supply chain to audit.
