# Roadmap

Capabilities beyond Phase 1, one or two lines each, so their requirements are not lost before their specifications are written. Each becomes a specification when its phase starts, written against a running system. What a shipped plan left is on the [backlog](backlog.md).

## Assisted submission

A slice of its own, marked A in the specifications, which shipped after work package 12 of the [Phase 1 plan](phase-1-plan.md) and before Phase 2; its follow-ups are on the [backlog](backlog.md). It is not part of Phase 3's AI work, since it needs none of it. Specification: [Assisted submission](assisted-submission.md). Work packages: [Assisted submission plan](assisted-submission-plan.md).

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

Deadlines from a fact, escalation, rule tables, vetoes and override, claim, `reopen-case`, Conditions, delegation, and the reads across Cases shipped in the [Core depth plan](core-depth-plan.md), complete on 2026-10-10. Offices and office authority wait for a plan of their own ([backlog](backlog.md)).

- External Participants: by emailed link, shipped on 2026-10-11 ([External Participants plan](external-participants-plan.md)); then the portal (a session by emailed one-time code, a list of open asks), server-rendered, themed per Organization; Shares to non-tenants.
- Organization tree with ownership and monitoring edges, Shares, roll-ups; the monitoring isolation test.
- Case mailboxes: inbound email only to system-owned addresses; never mailbox read scopes on user mailboxes.
- Public records sources: a port per public registry whose adapters set facts as the System on the registry's channel, never over a person's value, and never decide; boundary profiles read an imported file (ADR 0010). The FAC watch and the System starting a subrecipient's next Audit year shipped on the `file` adapter on 2026-10-11 ([Public records plan](public-records-plan.md)); the live FAC adapter, SAM exclusions with v1.5's screening, and Evidence once `reference` Evidence exists are on the [backlog](backlog.md).
- Across Cases: a Case citing another Case's Decisions as Evidence. A Party's Cases and an Audit package over several Cases shipped in the core depth plan.
- Plans and entitlements: Free, Team, and Enterprise, under the rule in `DECISIONS.md` that a plan never gates the record and taking part is free; boundary installs read the offline entitlement file in [Deployment profiles](deployment-profiles.md).
- Webhooks for every event type: signed to Standard Webhooks, thin, retried for three days, logged and sent again by hand, turned off with their owner told after the last failure; REST Hooks for automation tools; `external_ref` and a signed, expiring callback on `start-case`; every inbound call verified (ADR 0014). Built in wave 5.
- Apps (ADR 0014): an Installation per Organization with its App Actor on channel `app:<slug>`, scopes as registry permissions with a purpose each, re-approval when they grow, never a review or approval, a submission or acknowledgement only where a Process names it; uninstalling cancels pending work visibly. Built in wave 5 for private Apps a customer's administrator installs; the public directory waits for the app platform.
- API versioning first, before the public API ships (ADR 0015): unknown input fields refused, the `OfRecord-Api-Version` header and its echo, `since` in the registry, open enums with `unknown`, `get-meta` for discovery, and the breaking-change check (`pnpm api:compat`), built in Wave 4. The API version recorded on API tokens, OAuth clients, and Installations comes with them, and the change-module engine waits for the first real breaking change.
- Public REST with OpenAPI; first MCP release with safety tiers 1 to 4; API tokens intersected with the owner's live grants. With it, the draft rules of ADR 0013: tier 2 split, Drafts and their page, the channel on every write, the permission rule layers and modes, outside text labelled in tool results. With it too, ADR 0014's named toolsets, the read-only mode, and authorization managed by the identity provider. With it, ADR 0013's gateway for outside agents: any outside agent drafts under the permission rules and the record shows it, a person confirms any open Draft on their Assignment from the emailed page or a card, and outside clients never decide a judgement.
- The fixed rule (ADR 0002, section 7): a Decision made with no model, in every profile, boundary installs included.
- Teams approvals, moved from Phase 4 (ADR 0014), built in Wave 4 for the commercial, GCC, GCC High, and DoD clouds by profile, with a local fake Teams for development and tests; the boundary's tab and Graph notifications are next: OfRecord's chat port and core (the approval card from the emailed page's content, a chat identity connected once or the same Entra tenant, clicks as retry-safe jobs, `decide` under the Case lock, every copy rewritten, "Recording your decision…" until confirmed); the bot with Universal Actions, commercial and GCC first, then Azure Government; boundary installs get a Teams tab and Graph notifications and no Approve button.
- Slack approvals, right after Teams (ADR 0014): one more adapter on the same chat port and core, `slack.com` or `slack-gov.com` by profile; SaaS ships one Marketplace app, and agency Slack work waits on Slack's or counsel's reading of the Marketplace terms for single-tenant installs.
- Power Platform custom connector generated from OpenAPI, for GCC, GCC High, and DoD tenants, generated against a pinned API version (ADR 0014, ADR 0015).
- Microsoft Graph document source adapter; Drive and Box by demand.
- Operational reporting: `run-report` and `query-sql` over tenant-scoped views, with `as_of`; per Process, what the product saved, from the history: time from open to Decision, deadlines met, and time to export an Audit package.
- Templates: Subaward monitoring and Single audit follow-up under 2 CFR 200 shipped on 2026-10-10 ([Subrecipient monitoring plan](subrecipient-monitoring-plan.md)); next, subcontract and vendor approval, 8(a) compliance (subcontract files against the purchasing-review criteria, consent to subcontract, and the self-performance ledger per contract, option, and order), purchase request variants per segment.

## Phase 3: automation and AI

- DocuSign as an Evidence source (ADR 0014), and a Granola import as one more transcript source of a Meeting (ADR 0018). Sooner when a customer asks.
- Automations: triggers (Requirement opened or overdue, Evidence added, fact changed, schedule, inbound email, webhook), conditions, actions (notify, assign, set fact, add Evidence, request Evidence, call webhook, start Case, decide a submission or acknowledgement only).
- Agents (ADR 0017): the Agent Actor with goal, bounded tools, Policies to cite, budget, Sponsor, and version; Drafts addressed to the people a Requirement asks; the registry field saying what an Agent never does, only drafts, or may do inside an Envelope; the Agent act row, with the judge's review on it, from its first migration. They draft for people to confirm, and act by themselves only inside a Process version's Envelope and under an Organization permission rule, in the order ADR 0017 fixes: the floor, then deny, draft, and act rules, then the Envelope and any pre-act Check. In `auto`, a separate judge then reviews every act, may only narrow what the rules allow, always reviews a judgement, and never reads outside text. A judgement acts by itself only past the judge, after the Agent and the judge each prove themselves against blind decisions on that Requirement, under a rule two people holding `org.manage` set and confirmed, and once the rule names the customer's auditors who accepted it. A Run that read outside text drafts unless a Process version allows otherwise under such a rule; the Outcomes `DECISIONS.md` names stay Drafts; waiving and overriding are never theirs, nor is a bypass of separation of duties. Submissions and acknowledgements first, then one review Requirement. Runs retained with the Case by reference and hash, not prompts verbatim. Checks on what is submitted are not Agents and ship earlier, in the assisted submission slice.
- Model: text completion joins the typed decisions the assisted submission slice ships; adapters run in the API process, provider and region per profile, zero retention; unavailable in profiles without an authorized endpoint. A gateway service is weighed when a second consumer arrives or a profile requires one egress point, and holds no task logic (ADR 0009).
- The assistant (ADR 0013): helps a person with anything the API reaches, as that person, through the MCP tools; drafts what is sensitive; labels its text; unavailable without a text adapter.
- Knowledge base: Policies and Organization documents indexed; `explain-requirement` and `ask-knowledge-base` answer only with citations.
- Authoring: `import-tracker` first, since historic Cases give ADR 0017's baselines: from XLSX or CSV with historic rows as closed Cases and `as_of` history, and open applications gathered offline as new Cases with `channel = import`, planned and applied through the import job Records use since wave 7 (`create-import`, `map-import`, `apply-import`, `undo-import`, a target of `cases` beside `records`); then `draft-process`, `draft-form`, `draft-report`; a conversational first run. All proposals until saved; saving verifies and records the source.
- Compliance reporting: Report templates mapping Case data to fields with the Policy satisfied; a Filing is a Case in a Process so its approval is in history; Schedules; failed scheduled reports raise an Assignment. Filings are the only artifact that crosses a deployment.
- Point-in-time reporting: every Report, Filing, and SQL query accepts `as_of` and is deterministic; every Export is stamped with `as_of`, Actor, filters, and version and is logged.
- Documents: Packages as versioned manifests for Filings; electronic signature and external issuance as Version events; retention, holds, and disposition beyond meetings as a policy layer (meeting material's came in wave 6); PDF conversion, embeddings, summaries as Renditions.
- Relationships between Parties: a typed relationship, such as descendant of or subsidiary of, with its own Evidence.
- Templates: board resolution, scholarship or benefit application, shareholder enrollment and stock transfers, IRB review, contract clearance.

## Wave 6: the Case as a workspace

The owner's direction of 2026-10-15: the Case is where its decision is made, not a filing cabinet. Plan: `~/.claude/plans/wave-6.md`; decisions in [DECISIONS.md](../DECISIONS.md), the entry on the Case as a workspace.

- Pages (ADR 0016): working text for memoranda, determinations, and minutes, append-only revisions with author spans and a hash chain, one writer at a time with suggestions as Drafts, Freeze into a Version only when every reference resolves, revision history with restore; Outlines per Process version; typed references from a reason, Comment, or page, and Cited by on each cited item; filters by Attribute value on `list-cases`. It needs no model of OfRecord's.
- The assistant (ADR 0013) and text completion (ADR 0009): chat over a Case, a Party's Cases, or a Meeting, citations by id and version, a coverage note, "Draft my reason", and section edits to a page, each a Draft. Off in SaaS until a provider's zero-retention terms are signed.
- Meetings (ADR 0018): a Meeting on a Case with its transcript from OfRecord's capture, Microsoft Teams, or an uploaded file; Your notes; Enhanced notes and follow-ups as Drafts; the transcription port; consent in layers; read-only calendars by choice.
- Retention classes and legal holds, brought forward from Phase 3, before capture for any government customer.
- The desktop app for macOS and Windows (ADR 0018, section 10), local-first for soft data (ADR 0016, section 8), last in the wave and behind an attorney's review of the consent design.
- A baseline of per-Process measures first, so the wave's before and after is a number.
- Next wave: the first hosted Agent on this workspace, committee mode with a vote rule, Google Meet and Zoom as transcript sources, stored questions that replay (ADR 0016, section 3), and a ServiceNow recipe.

## Phase 4: deployment shapes and integrations

- Infrastructure profiles for the federal civilian and IL5 boundaries; allowed-service lists; adapter exclusion at build; the deployment kit with control statements written to the FedRAMP High baseline.
- Microsoft Graph mail. Teams approvals moved to Phase 2 (ADR 0014).
- Views as the source of custom screens; process migration tooling.

## Later

- A vendor-hosted government SaaS shape at FedRAMP High on Assured Workloads, through a sponsoring agency and, where it shortens the path, an already-authorized hosting platform.
- Zapier and Make apps from the same generated definition as the Power Platform connector, SaaS only, when a SaaS customer asks (ADR 0014).
- The private app platform (ADR 0014): signed declarative bundles whose UI is drawn only through `@ofrecord/ui`, logic on the developer's backend (SaaS) or as WebAssembly functions OfRecord runs, approved per version by the Organization's own administrator, reviewed by OfRecord only when listed publicly, every bundle signed, a kill list over every app, boundary installs importing bundles as files; first for connectors and state-specific templates. Then WebAssembly functions in every shape and a public directory. Never plugins with access to the page.

## Integrations in build order (ADR 0014)

1. The App Actor and Installations (Phase 2; built in wave 5).
2. Signed webhooks with three-day retries, REST Hooks, and `external_ref` on `start-case` (Phase 2; built in wave 5).
3. MCP as ADR 0013, with named toolsets, a read-only mode, and authorization managed by the identity provider, and ADR 0013's gateway for outside agents (Phase 2).
4. Teams (Phase 2, moved from Phase 4).
5. Slack (Phase 2, right after Teams).
6. The Power Platform custom connector generated from OpenAPI (Phase 2, late).
7. DocuSign as Evidence (Phase 3, or sooner on demand); Granola as a transcript source on demand (ADR 0018).
8. Zapier and Make, SaaS only (on demand).
9. The private app platform; then WebAssembly functions and a public directory (Later).
