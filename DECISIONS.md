# Decisions

Choices made where the build brief was silent or overridden, with reasons. Newest first.

## 2026-09-12 — Reset to docs-only; pre-ADR code moved to a spike branch

The initial schema (`0001_core.sql`) and engine package were written before the stack decision, the dependency doctrine, and the ADRs, outside the plan-build-review process this repo uses. Both are preserved on branch `spike/pre-adr-prototype` as reference. What the spike validated and nothing more: verification-on-save over compiled workflow nets is implementable in a small pure package; the mandatory-step-bypass acceptance test is achievable with plain-language findings. Implementation begins fresh under the ADRs, with the schema owned by Drizzle definitions from the start (single source of truth) and every component built through planned, reviewed work.

## 2026-09-12 — Product focus: usability is the product; auditability is the substrate (owner correction)

The purchase driver and renewal driver is operational usability — status visible, expectations clear, approvals fast, rework loops short, nothing silently overdue. Audit-grade properties are structural (temporal values, firing log, verification) precisely so they cost no ongoing product attention and appear in the daily experience only as absence of fear. Implications: UX quality bar is Linear-class, not govtech-class; demos lead with speed and clarity, the audit package closes; feature prioritization weighs operator friction removed above evidence produced; any surface that makes a user feel like they are operating compliance software is a defect.

## 2026-09-12 — Sync engine: Linear-feel via two-class writes; Electric + TanStack DB later, never optimistic firings

Owner goal: "the Linear of review-and-approval workflows." Design: **two write classes** — soft data (comments, drafts, pre-decision attribute edits, views) may be optimistic/synced; **firings (assignment completion, decisions, evidence-binding) are never optimistic** — server-authoritative transactions with guard evaluation, request/response. Phasing: Phase 1–2 = TanStack Query + SSE event invalidation (live-enough at <5k users) + keyboard-first UI/command palette/Router preloading (most of the "Linear feel" is UI, not sync). Phase 3+ = read-path partial replication via **self-hosted ElectricSQL** (Apache-2.0, in-boundary container; write-path deliberately absent = our model) + **TanStack DB** client store with optimistic soft-writes. Note: the append-only firing log + temporal attribute values already constitute the change feed — audit substrate doubles as sync substrate; no second bookkeeping. Shape-access filtering enforced by our auth proxy in front of Electric (RLS parity). Email/portal surfaces stay static server HTML, excluded from sync entirely.

**Refined by Linear-architecture research (2026-09-12; wzhudev RE repo, Artman talks/interviews):** (1) per-tenant monotonic sync cursor over the existing change feed (firing log + attribute history) — Linear's lastSyncId pattern, tenant-scoped; (2) the delta endpoint (`changes from cursor A→B`) doubles as an auditor-facing primitive; (3) offline decision writes never silently replay — pending-intent with live re-confirmation, or decision actions disabled offline (v1); (4) no undo on decisions — compensating decision events only; soft data gets transaction undo; (5) sync-path permission filtering at the shapes proxy using the same scopes as RLS (clients with local caches make sync an access-control surface); (6) skip Linear's full-bootstrap lineage entirely (partial/query-scoped from day one — their machinery for retrofitting partiality is scar tissue we never need); (7) ecosystem verdict confirmed: Replicache in maintenance mode, Zero pre-beta (offline writes disabled by design), Electric + TanStack DB production pair whose per-action opt-in optimism makes the two-class write policy native. Linear's core invariant — durable store updates only from server-confirmed deltas; optimism lives only in memory — adopted and extended to the UI layer for decision writes.

## 2026-09-12 — Tech stack (discussed and decided with owner; research-verified)

**Language**: TypeScript everywhere (Node LTS). Rationale: single-schema pipeline (zod → OpenAPI → MCP → frontend types) is load-bearing per brief §3a; scale (<5k users/deployment, owner-stated) nullifies Go/Rust runtime arguments; risk class is logic not memory. Guardrails: FIPS-capable distroless base images; engine stays pure (portable to WASM/sidecar if ever needed); CPU work (verification, PDF, imports) in worker processes.

**Shape**: modular monolith, one deployable image + workers. **Postgres is the backbone** — data, temporal history, jobs, full-text, vectors (pgvector). Optional read replica solely to isolate `query-sql`. Minimizes per-boundary allowed-service list: Cloud Run/GKE, Cloud SQL, GCS, KMS, Vertex.

**Import doctrine**: import only for (1) adversarial-input parsing, (2) OS-scale software, (3) official SDKs for moving specs, (4) true winner-class adoption. Otherwise roll our own, studying the reference implementation and porting its test cases. License gate: MIT/Apache/BSD only (no AGPL). Transitive-tree budget applies (hono chosen over fastify for this reason).

**Runtime imports (13, pinned)**: zod · pg · drizzle-orm (≥0.45.2 — CVE floor; v1.0-rc migration planned) · hono · openid-client · postal-mime (zero-dep MIME winner) · exceljs (behind adapter; SheetJS npm disqualified — frozen 2022, 2 HIGH CVEs unpatched on npm) · @modelcontextprotocol/sdk (official; absorbs 2026-07-28 spec revision) · ai + @ai-sdk/google-vertex (caged inside the model gateway; pin major, majors ship ~6-monthly with LTS-like patching; NOTE: Vertex structured-output schemas exclude unions/records — design determination schemas accordingly) · google-auth-library · playwright-core (PDF print pipeline) · OpenTelemetry (per-boundary sinks).

**Identity per profile — WorkOS on SaaS, direct OIDC in boundaries.** SaaS profile uses WorkOS as the identity adapter (SAML termination, SCIM Directory Sync, and customer-IT self-serve IdP onboarding, all outside our SBOM; per-connection pricing accepted as support-time arbitrage; behind the identity port, swappable). Government boundary profiles use direct openid-client OIDC against agency IdPs (PIV/CAC via their federation) — no WorkOS, nothing external in the auth path. Consequence: the hand-rolled SCIM subset is deferred indefinitely (WorkOS covers SaaS SCIM; boundaries JIT-provision from OIDC claims; build only on contractual demand).

**SAML: zero in-process.** Both Node SAML libraries show recurring critical signature-bypass CVEs (7 across lineages incl. 2026). SAML terminates at a per-profile broker (agency IdP federation / OIDC bridge / Keycloak); the app consumes OIDC only. Fallback if contractually forced: @node-saml ≥5.1.0, isolated behind the identity port.

**Rolled our own** (with reference implementations studied): Postgres job queue (SKIP LOCKED; ref: pg-boss) · SCIM subset (RFC 7643/7644) · PDF orchestration on playwright-core (ref: Gotenberg flags) · diagram layout for our restricted net shapes (escape hatch: elkjs) · route/tool registry emitting REST + OpenAPI (zod 4 native JSON schema) + MCP tools from one definition · rate limiting · webhooks · magic links · Vertex REST fallback client · Run loop (no agent frameworks — Runs must log prompts/outputs verbatim).

**Frontend**: TanStack Start + Router + Query + Form (+zod) + Table + Virtual; shadcn/ui everywhere (copy-in — not a dependency); Tailwind build-time. Carve-out per brief low-bandwidth rule: approve-from-email pages and the External Participant portal are server-rendered minimal-JS surfaces — no hydrated React on those paths.

**Deferred judgments recorded**: exceljs may be replaced by a minimal in-house reader if its tree causes audit noise; ai SDK major upgrades are deliberate events, never routine bumps.

## 2026-09-12 — Ports & adapters for all environment-varying dependencies (owner directive)

Identity, email, storage, KMS, model gateway, and any future external dependency (payments, SIEM export) follow one pattern: the core defines a **port** (interface in `packages/ports`); environment-specific **adapters** implement it (`packages/adapters/*`); a **deployment profile** (config, not code) selects adapters at startup. Core never imports an adapter. Rationale: the right provider differs per segment (local gov, state, federal, private) and per boundary; swappability is an owner requirement.

**Deployment profile matrix (initial defaults; each cell is config):**

| Profile | Identity (Members) | External Participants | Email out / in | Storage/KMS |
|---|---|---|---|---|
| SaaS commercial/private | Entra ID, Okta, or Google via OIDC/SAML + SCIM | magic links | Postmark or SES on system domain / system Case mailboxes | GCS + Cloud KMS |
| State & local gov | Entra ID (dominant in gov M365 shops) via SAML; Okta alt | magic links; Login.gov optional where adopted | customer M365 via Graph `Mail.Send` / Graph-subscribed Case mailboxes | GCS + CMEK |
| Federal civilian (Assured Workloads FedRAMP High) | agency IdP federation (PIV/CAC behind their IdP) | agency-approved magic links or agency IdP | agency M365 via Graph / agency-owned Case mailboxes | in-boundary GCS + CMEK |
| DoD IL5 | agency IdP (CAC) | rarely enabled | agency mail only | IL5 allowed-service list |

**Purchase thresholds (ex-open-question 3) are template parameters, not code**: tier boundaries, approver roles, and delegation matrices live as data in the Process definition per brief §3c. Ship segment variants of template #2 (corporate delegation-of-authority; local-gov procurement thresholds; federal micro-purchase/SAT anchors) — same Process shape, different numbers.

## 2026-09-12 — "Project" stays "Project"

Owner doesn't care (ex-open-question 2). Keeping the brief's working term; rename remains one word if a segment ever demands it.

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
