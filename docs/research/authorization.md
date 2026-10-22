# Authorization: SpiceDB, a homegrown relationship engine, or row-level security

Evidence behind ADR 0008. Sources: the SpiceDB source, the AuthZed documentation and case studies, and a SpiceDB schema for this product's model validated with SpiceDB's own engine (`authz/`, retired from the repository on 2026-10-22 and kept in git history; ADR 0008, section 4).

## What SpiceDB is

A Zanzibar implementation in Go, Apache-2.0, single static binary, Postgres 14+ as a recommended single-region datastore with no extensions required. Relationship tuples of the form `resource:id#relation@subject:id[#relation]`; a schema language with relations, permissions, union, intersection, exclusion, arrows, wildcards, and CEL caveats; `CheckPermission`, `LookupResources`, `LookupSubjects`, `Watch`; snapshot tokens (ZedTokens) for causal consistency.

Facts that matter for this product:

| | Finding |
|---|---|
| Tables | Unqualified names (`relation_tuple`, `schema`, `caveat`, `alembic_version`), its own MVCC layer with `xid8` transaction rows, serializable writes, 24-hour GC window. Needs a dedicated database; cannot share a schema with the application database. |
| Outbound calls | Telemetry to AuthZed hourly and a GitHub release check on every start, both on by default; both disabled by flag. |
| Paid-only | Audit logging, per-token API restrictions, Materialize (precomputed permission sets), SSO. |
| Compliance evidence | SOC 2 and SOC 3 only. No FedRAMP, GovCloud, HIPAA, or government case study found. |
| Release cadence | Roughly one minor per month, with five consecutive yanked releases in 2026 (`CHANGELOG.md`); datastore migrations documented as compatible across one minor only; no written API stability policy found. |
| Reverse lookup | `LookupResources` is the heaviest API: intersections and exclusions fall back to bulk checks, paged results can repeat, unbounded calls have caused out-of-memory. AuthZed's own guidance prefers `CheckBulkPermissions` over a paged candidate set. |
| Minimal core | The check algorithm without dispatch, caching, or caveats is a few hundred lines. Roughly 2,000 Go lines in `internal/graph/check.go` and neighbours, most of it batching and concurrency. |
| Testing | A YAML validation format (schema, relationships, assertions, expected subject lists) and a brute-force consistency oracle. Both port to any engine. |
| Dual write | Tuples mirror the application's foreign keys. AuthZed's own writing concedes there is no clean answer: outbox and reconciliation, or SpiceDB as the source of truth. |

Production users on self-hosted Postgres exist (Reddit Ads, Matillion on the enterprise build). The in-house Zanzibar write-ups found (Carta, Airbnb, Rover, Melange, Gojek) all skipped snapshot tokens; the Postgres-native ones evaluate inside the same transaction as the data, which removes both the dual-write and new-enemy problems.

## This product's model as a SpiceDB schema

`authz/ofrecord.zed` expresses the Organization tree with both edge kinds, Roles as flag relations, Organization-wide and Project grants, the permissions, Cases, per-Case Shares scoped to Requirements and Attributes, Requirement eligibility including live Role groups, API tokens, and Comment and Record visibility. `authz/fixture.yaml` holds the isolation rules from the tenancy document as assertions. `go run . fixture.yaml .` in that directory checks them with SpiceDB's `pkg/development` engine.

Findings:

- **Monitoring edges are inert by construction.** The `monitor` relation appears in no permission; every grant is intersected with the ownership family. That is the same property the RLS design gets from having no monitoring predicate.
- **Requirement scoping is natural.** One object per applicable Requirement, one tuple per visible or actable one.
- **Attribute scoping needs a caveat**, because a plain relation cannot bind "this Attribute under this Share". Caveated permissions cannot be enumerated, so Attribute filtering stays in SQL under every architecture.
- **API token permission subsets** need either a caveat echoing the permission name or one relation per permission. Neither is better than checking `permissions[]` in the service.
- **`case_requirement.view` must not inherit `case.read`**, or a recipient sees every Requirement. The graph needs the same negative tests as RLS.
- **Live Role groups** (`project_role#holds` as an eligibility subject): a revoked grant takes effect at completion without re-resolving Assignments.

## Request flows

| Operation | With SpiceDB | What Postgres still does |
|---|---|---|
| `list-cases` | `LookupResources` for readable Projects, plus a separate permission for Shares, or it enumerates every Case in every readable Project | `WHERE project_id IN (...) OR id IN (...)`, which is what the session settings and Share condition already are |
| `get-case` for a Share recipient | `Check` on the Case, bulk checks per Requirement | The row lives in the owning tenant. If RLS is reduced to tenant isolation, RLS blocks the read and the service must switch session on SpiceDB's say-so. Either the Share condition stays in RLS or the service becomes the cross-tenant gate. |
| `complete-assignment` | `Check` on the Requirement at full consistency | Row lock, engine checks, history writes. The lock does not cover SpiceDB; a grant revoked between check and commit is a race unless every check is fully consistent. |
| `query-sql` | Cannot call SpiceDB from arbitrary SQL. Compute allowed sets first, load them into the session. | Views still join Share scope for Requirement and Attribute columns. |
| Audit package | `Check` plus bulk checks, log the ZedToken | The package can no longer say it was generated under database-enforced access. |

Consistency: RLS evaluates the Share condition in the same snapshot as the data. SpiceDB reads at a quantized revision, five seconds by default, so a revoked Share still grants access within that window unless every surface carries the ZedToken from the revocation. Revocation becomes a dual write across two stores with no transaction spanning them. Authorization history is available only inside SpiceDB's GC window, so "what could this user see as of last March" is unanswerable; the RLS design answers it from the interval columns on grants, edges, and Shares.

## Three architectures

| | A. Row-level security (adopted) | B. SpiceDB as authority | C. Tuples table and check function in Postgres |
|---|---|---|---|
| Consistency | one snapshot; temporal authz from bitemporal columns | eventual, ZedToken-managed; 24-hour history | one snapshot; temporal if tuples carry intervals |
| List queries | index range on `project_id`, small `IN` set for Shares; the `EXISTS` over JSON scope needs care | Project sets fine; Case-level lookup is linear in Cases readable | a per-row recursive function is the wrong primitive; a set-producing function evaluated once per statement is the right one |
| Boundary install | nothing added | a Go container, roughly 200 Go modules in the SBOM, a second database with its own migrations, HA, FIPS posture of Go crypto to defend, outbound calls to disable | nothing added |
| Effort | baseline | high: outbox, reconciliation, ZedToken plumbing through four surfaces, session switching for Shares, two test suites | medium: a few hundred lines of SQL, port the SpiceDB assertion format |

## Fit

This product's visibility is coarse (a small set of Projects) plus a small enumerable exception set (Shares) plus columnar scoping (Attributes). The graph is four levels deep with a single ownership parent. Zanzibar's strength is deep, irregular, per-object sharing at Drive scale, and its reverse lookup is the price paid for that generality. Here the reverse lookup is a two-level recursive query over `role_grants` and `organization_edges`.

The graph is simpler only for cross-Organization roll-ups over ownership edges, which are Phase 2 and expressible as a recursive CTE inside the same function.

## Sources

- SpiceDB source, v1.56.2: `internal/datastore/postgres`, `internal/graph/check.go`, `pkg/development`, `TELEMETRY.md`, `CHANGELOG.md`.
- AuthZed documentation: consistency (authzed.com/docs/spicedb/concepts/consistency), datastores, protecting a list endpoint, migrating schema, Postgres FDW, Materialize, audit logging and restricted API access under the AuthZed product docs; TELEMETRY.md in the repository.
- AuthZed trust center (security.authzed.com), customers page, pricing page.
- AuthZed blog: the dual-write problem (2025-01-02 and 2025-09-16), ZedTokens (2023-10-18), Google Cloud IAM modeling (2023-01-19).
- In-house Zanzibar write-ups: Carta (2021), Airbnb Himeji (2021), Rover "OpenFGA in pure Postgres" (2025-03-20), Melange (2026-01-13), Gojek (2026-05-02).
- SpiceDB security advisories GHSA-m54h-5x5f-5m6r and GHSA-3c32-4hq9-6wgj (LookupResources correctness).
