# Roadmap

Capabilities beyond Phase 1, one or two lines each, so their requirements are not lost before their specifications are written. Each becomes a specification when its phase starts, written against a running system.

## Assisted submission

A slice of its own, marked A in the specifications, which shipped after work package 12 of the [Phase 1 plan](phase-1-plan.md) and before Phase 2; its follow-ups are in its plan. It is not part of Phase 3's AI work, since it needs none of it. Specification: [Assisted submission](assisted-submission.md). Work packages: [Assisted submission plan](assisted-submission-plan.md).

- Checks: typed questions a Process author attaches to a Form, a document type, or a Requirement, answered by a model while the requester is on the page, stored, and shown to the reviewer beside the Evidence.
- The dial per Check (advise, require, decide) under a ceiling the deployment profile sets; `decide` on submission and acknowledgement Requirements only.
- Return asks: the reviewer's reason becomes specific asks, and the resubmission is checked against exactly those.
- Stored runs, never re-run; comparisons of amounts, counts, and dates in code; a blind sample of what a Check would satisfy goes to a person.
- Each Check scored against what people later decided; process health from the same history.
- The model port's typed-decision method, the fixture adapter for development and tests, and the `jev` and `claude` adapters for SaaS.
- The purchase request template gains Checks on its quote and justification.

Depends on: the web Forms and Case pages (packages 9 and 11), the Process editor (10), the purchase request template (12), text Renditions and the emailed upload (8), the emailed page (7), the registry and the job queue (5), and the ports and profile loader (4).

Does not depend on: Agents, Automations, Runs, the Knowledge base, drafting, text completion through the model port, External Participants, Shares, MCP, or anything else in Phase 2 or 3. SSO (package 13) may land before or after it.

Must keep: evaluation never reads a model; reviews, approvals, waivers, and overrides stay with people; the Audit package prints stored results; boundary profiles call nothing outside their boundary.

## Phase 2: outside the walls

Deadlines from a fact, escalation, rule tables, vetoes and override, claim, `reopen-case`, Conditions, delegation, and the reads across Cases shipped in the [Core depth plan](core-depth-plan.md), complete on 2026-10-10. Offices, listed below, wait for a plan of their own.

- External Participants: by emailed link first ([External Participants plan](external-participants-plan.md)), then the portal (a session by emailed one-time code, a list of open asks), server-rendered, themed per Organization; Shares to non-tenants.
- Organization tree with ownership and monitoring edges, Shares, roll-ups; the monitoring isolation test.
- Case mailboxes: inbound email only to system-owned addresses; never mailbox read scopes on user mailboxes.
- Escalation on overdue Requirements: an additional Assignment to a named assignment policy after a delay; never a state change.
- Deadlines from a fact: a Requirement's deadline counted in calendar months from a date fact, such as six months from an audit's acceptance or nine from a fiscal year end; flagged and never enforced, like every deadline.
- Public records sources: a port per public registry (the Federal Audit Clearinghouse first, SAM exclusions with v1.5's screening) whose adapters set facts as the System on the registry's channel, never over a person's value, add Evidence once `reference` Evidence exists, and never decide; the System starts a Case on a timer behind a Project setting; boundary profiles read an imported file ([Public records plan](public-records-plan.md), ADR 0011).
- Across Cases: a Party's Cases in one view, a Case citing another Case's Decisions as Evidence, and an Audit package over several Cases.
- Plans and entitlements: Free, Team, and Enterprise, under the rule in `DECISIONS.md` that a plan never gates the record and taking part is free; boundary installs read the offline entitlement file in [Deployment profiles](deployment-profiles.md).
- Webhooks for every event type: signed to Standard Webhooks, thin, retried for three days, logged and sent again by hand, disabled with an Assignment to their owner after the last failure; REST Hooks for automation tools; `external_ref` and a signed, expiring callback on `start-case`; every inbound call verified (ADR 0018).
- Apps (ADR 0018): an Installation per Organization with its App Actor on channel `app:<slug>`, scopes as registry permissions with a purpose each, re-approval when they grow, never a review or approval, a submission or acknowledgement only where a Process names it; uninstalling cancels pending work visibly.
- API versioning first, before the public API ships (ADR 0019): unknown input fields refused, the `OfRecord-Api-Version` header and its echo, `since` in the registry, open enums with `unknown`, `get-meta` for discovery, and the breaking-change check (`pnpm api:compat`), built in Wave 4. The API version recorded on API tokens, OAuth clients, and Installations comes with them, and the change-module engine waits for the first real breaking change.
- Public REST with OpenAPI; first MCP release with safety tiers 1 to 4; API tokens intersected with the owner's live grants. With it, the draft rules of ADR 0017: tier 2 split, Drafts and their page, the channel on every write, the permission rule layers and modes, outside text labelled in tool results. With it too, ADR 0018's named toolsets, the read-only mode, and authorization managed by the identity provider.
- Teams approvals, moved from Phase 4 (ADR 0018), built in Wave 4 for the commercial, GCC, GCC High, and DoD clouds by profile, with a local fake Teams for development and tests; the boundary's tab and Graph notifications are next: OfRecord's chat port and core (the approval card from the emailed page's content, a chat identity connected once or the same Entra tenant, clicks as retry-safe jobs, `decide` under the Case lock, every copy rewritten, "Recording your decision…" until confirmed); the bot with Universal Actions, commercial and GCC first, then Azure Government; boundary installs get a Teams tab and Graph notifications and no Approve button.
- Slack approvals, right after Teams (ADR 0018): one more adapter on the same chat port and core, `slack.com` or `slack-gov.com` by profile; SaaS ships one Marketplace app, and agency Slack work waits on Slack's or counsel's reading of the Marketplace terms for single-tenant installs.
- Power Platform custom connector generated from OpenAPI, for GCC, GCC High, and DoD tenants, generated against a pinned API version (ADR 0018, ADR 0019).
- Microsoft Graph document source adapter; Drive and Box by demand.
- Operational reporting: `run-report` and `query-sql` over tenant-scoped views, with `as_of`; per Process, what the product saved, from the history: time from open to Decision, deadlines met, and time to export an Audit package.
- Offices and office authority, delegation, vetoes and override, Conditions, rule tables, claim, `reopen-case`.
- Templates: subrecipient monitoring under 2 CFR 200 ([Subrecipient monitoring plan](subrecipient-monitoring-plan.md)), subcontract and vendor approval, 8(a) compliance (subcontract files against the purchasing-review criteria, consent to subcontract, and the self-performance ledger per contract, option, and order), purchase request variants per segment.

## Phase 3: automation and AI

- DocuSign and Granola notes as Evidence sources (ADR 0018). Sooner when a customer asks.
- Automations: triggers (Requirement opened or overdue, Evidence added, fact changed, schedule, inbound email, webhook), conditions, actions (notify, assign, set fact, add Evidence, request Evidence, call webhook, start Case, decide a submission or acknowledgement only).
- Agents: goal, bounded tools, Policies to cite, budget; output lands as Evidence at a review a human decides; never a review or approval Decision. Runs retained with the Case, prompts and outputs verbatim. Checks on what is submitted are not Agents and ship earlier, in the assisted submission slice.
- Model: text completion joins the typed decisions the assisted submission slice ships; adapters run in the API process, provider and region per profile, zero retention; unavailable in profiles without an authorized endpoint. A gateway service is weighed when a second consumer arrives or a profile requires one egress point, and holds no task logic (ADR 0009).
- The assistant (ADR 0017): helps a person with anything the API reaches, as that person, through the MCP tools; drafts what is sensitive; labels its text; unavailable without a text adapter.
- Knowledge base: Policies and Organization documents indexed; `explain-requirement` and `ask-knowledge-base` answer only with citations.
- Authoring: `draft-process`, `draft-form`, `draft-report`, `import-tracker` from XLSX or CSV with historic rows as closed Cases and `as_of` history, and open applications gathered offline as new Cases with `channel = import`; a conversational first run. All proposals until saved; saving verifies and records the source.
- Compliance reporting: Report templates mapping Case data to fields with the Policy satisfied; a Filing is a Case in a Process so its approval is in history; Schedules; failed scheduled reports raise an Assignment. Filings are the only artifact that crosses a deployment.
- Point-in-time reporting: every Report, Filing, and SQL query accepts `as_of` and is deterministic; every Export is stamped with `as_of`, Actor, filters, and version and is logged.
- Documents: Packages as versioned manifests for Filings; electronic signature and external issuance as Version events; retention, holds, and disposition as a policy layer; PDF conversion, embeddings, summaries as Renditions; structured work products authored as Forms with rich-text fields.
- Relationships between Parties: a typed relationship, such as descendant of or subsidiary of, with its own Evidence.
- Templates: board resolution, scholarship or benefit application, shareholder enrollment and stock transfers, IRB review, contract clearance.

## Phase 4: deployment shapes and integrations

- Infrastructure profiles for the federal civilian and IL5 boundaries; allowed-service lists; adapter exclusion at build; the deployment kit with control statements written to the FedRAMP High baseline.
- Microsoft Graph mail. Teams approvals moved to Phase 2 (ADR 0018).
- Views as the source of custom screens; process migration tooling.

## Later

- A vendor-hosted government SaaS shape at FedRAMP High on Assured Workloads, through a sponsoring agency and, where it shortens the path, an already-authorized hosting platform.
- Zapier and Make apps from the same generated definition as the Power Platform connector, SaaS only, when a SaaS customer asks (ADR 0018).
- The private app platform (ADR 0018): signed declarative bundles whose UI is drawn only through `@ofrecord/ui`, logic on the developer's backend (SaaS) or as WebAssembly functions OfRecord runs, approved per version by the Organization's own administrator, reviewed by OfRecord only when listed publicly, every bundle signed, a kill list over every app, boundary installs importing bundles as files; first for connectors and state-specific templates. Then WebAssembly functions in every shape and a public directory. Never plugins with access to the page.

## Integrations in build order (ADR 0018)

1. The App Actor and Installations (Phase 2).
2. Signed webhooks with three-day retries, REST Hooks, and `external_ref` on `start-case` (Phase 2).
3. MCP as ADR 0017, with named toolsets, a read-only mode, and authorization managed by the identity provider (Phase 2).
4. Teams (Phase 2, moved from Phase 4).
5. Slack (Phase 2, right after Teams).
6. The Power Platform custom connector generated from OpenAPI (Phase 2, late).
7. DocuSign and Granola notes as Evidence (Phase 3, or sooner on demand).
8. Zapier and Make, SaaS only (on demand).
9. The private app platform; then WebAssembly functions and a public directory (Later).
