# Decisions

Choices made where the build brief was silent or overridden, with reasons. Newest first.

## 2026-09-12 — Product name: OfRecord

Decided by the product owner. Repo renamed rasor → ofrecord; packages `@ofrecord/*`; DB role `ofrecord_app`. Domain ofrecord.ai verified available today — register immediately (plus subaward.ai / nofindings.ai per the standing strategy recommendation). USPTO class-42 screen still prudent before external-facing use.

## 2026-09-12 — Initial scaffold

1. **Working codename: `rasor`** (Review & Approval System Of Record). Explicitly not the product name; a rename is a find-and-replace plus repo rename. Brief is silent on naming.
2. **Language/stack: TypeScript monorepo (pnpm workspaces).** Brief §4 says "your choice, prefer boring with clear FedRAMP/IL5 paths." One language across engine, API, and UI maximizes a solo founder's velocity; Node + managed Postgres + Cloud Run are all boring and Assured-Workloads-compatible. Main UI later: TanStack Start (owner's established convention); approver/portal surfaces server-rendered per brief §4 low-bandwidth rule.
3. **Engine is a pure, dependency-free package** (`packages/engine`): compile Process definitions → workflow nets, verify soundness, evaluate guards, produce firings. No I/O, no DB — fully unit-testable, embeddable in API and in `check-process`/`draft-process` paths.
4. **Data model before UI (brief §8)**: `db/migrations/0001_core.sql` is the first artifact. Postgres 15+; row-level security on `organization_id` + `project_id` from day one; firing log append-only enforced with REVOKE (brief §4, acceptance criterion).
5. **Temporal attributes implementation**: single `attribute_values` table, values closed by setting `active_until`; no UPDATE of value contents ever; current value = `active_until IS NULL`. `as_of` queries filter `active_from <= t AND (active_until IS NULL OR active_until > t)`.
6. **Verification approach (Phase 1)**: explicit-state exploration of the workflow net's reachability graph with a marking bound (WF-net soundness: option-to-complete, proper completion, no dead transitions) + mandatory-step bypass check (remove step; if completion still reachable → flagged) + separation-of-duties satisfiability deferred to guard-level checks. Sufficient for human-scale process definitions (≤ ~200 steps); revisit with structural analysis if state spaces blow up.
7. **Prior-art note**: the deployment doc in the strategy repo (decision-infra) listed a 4-cloud driver matrix; the brief supersedes with GCP-first + one internal model gateway (provider/region/boundary switchable per deployment). Gateway abstraction preserved, so nothing is lost.
