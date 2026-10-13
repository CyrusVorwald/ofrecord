# Roadmap

Capabilities beyond Phase 1, one or two lines each, so their requirements are not lost before their specifications are written. Each becomes a specification when its phase starts, written against a running system. What a shipped plan left is on the [backlog](backlog.md).

## Assisted submission

A slice of its own, marked A in the specifications, which shipped after Phase 1's purchase request template and before Phase 2, complete on 2026-10-08; its follow-ups are on the [backlog](backlog.md). It is not part of Phase 3's AI work, since it needs none of it. Specification: [Assisted submission](assisted-submission.md).

- Checks: typed questions a Process author attaches to a Form, a document type, or a Requirement, answered by a model while the requester is on the page, stored, and shown to the reviewer beside the Evidence.
- The dial per Check (advise, require, decide) under a ceiling the deployment profile sets; `decide` on submission and acknowledgement Requirements only.
- Return asks: the reviewer's reason becomes specific asks, and the resubmission is checked against exactly those.
- Stored runs, never re-run; comparisons of amounts, counts, and dates in code; a blind sample of what a Check would satisfy goes to a person.
- Each Check scored against what people later decided; process health from the same history.
- The model port's typed-decision method, the fixture adapter for development and tests, and the `jev` and `claude` adapters for SaaS.
- The purchase request template gains three Checks at `advise`: the vendor named on its intake Form, the vendor on the quote, and the quoted amount against the request.

Depends on: the web Forms and Case pages, the Process editor, the purchase request template, text Renditions and the emailed upload, the emailed page, the registry and the job queue, and the ports and profile loader, all Phase 1.

Does not depend on: Agents, Automations, Runs, the Knowledge base, drafting, text completion through the model port, External Participants, Shares, MCP, or anything else in Phase 2 or 3. SSO ([backlog](backlog.md)) may land before or after it.

Must keep: evaluation never reads a model; a Check never decides a review, approval, waiver, or override; the Audit package prints stored results; boundary profiles call nothing outside their boundary.

## Phase 2: outside the walls

Deadlines from a fact, escalation, rule tables, vetoes and override, claim, `reopen-case`, Conditions, delegation, and the reads across Cases shipped on 2026-10-10 ([Process definition](process-definition.md), [Case model](case-model.md); the core depth slice's choices are in [DECISIONS.md](../DECISIONS.md)). Offices and office authority wait for a plan of their own ([backlog](backlog.md)).

- External Participants: by emailed link, shipped on 2026-10-11 ([Tenancy and authorization](tenancy-and-authorization.md), Actors; [API and MCP surface](api-surface.md), Emailed pages); then the portal (a session by emailed one-time code, a list of open asks), server-rendered, themed per Organization; Shares to non-tenants.
- Organization tree with ownership and monitoring edges, Shares, roll-ups; the monitoring isolation test.
- Case mailboxes: inbound email only to system-owned addresses; never mailbox read scopes on user mailboxes.
- Public records sources: a port per public registry whose adapters set facts as the System on the registry's channel, never over a person's value, and never decide; boundary profiles read an imported file (ADR 0011). The FAC watch and the System starting a subrecipient's next Audit year shipped on the `file` adapter on 2026-10-11 ([ADR 0011](adr/0011-public-registries.md), sections 2 and 8; [API and MCP surface](api-surface.md), Organization); the live FAC adapter, SAM exclusions with v1.5's screening, and Evidence once `reference` Evidence exists are on the [backlog](backlog.md).
- Across Cases: a Case citing another Case's Decisions as Evidence. A Party's Cases and an Audit package over several Cases shipped on 2026-10-10 ([API and MCP surface](api-surface.md), `list-record-cases`; [Audit package](audit-package.md), Inputs).
- Plans and entitlements: Free, Team, and Enterprise, under the rule in `DECISIONS.md` that a plan never gates the record and taking part is free; boundary installs read the offline entitlement file in [Deployment profiles](deployment-profiles.md).
- Webhooks for every event type: signed to Standard Webhooks, thin, retried for three days, logged and sent again by hand, disabled with an Assignment to their owner after the last failure; REST Hooks for automation tools; `external_ref` and a signed, expiring callback on `start-case`; every inbound call verified (ADR 0018, sections 2 and 3).
- Apps (ADR 0018, section 1): an Installation per Organization with its App Actor on channel `app:<slug>`, scopes as registry permissions with a purpose each, re-approval when they grow, never a review or approval, a submission or acknowledgement only where a Process names it; uninstalling cancels pending work visibly.
- API versioning first, before the public API ships (ADR 0019): unknown input fields refused (a defect: today they are silently dropped), the `OfRecord-Api-Version` header and its echo, with the API version pinned on each API token, OAuth client, and Installation when it is made, `since` in the registry, open enums with `unknown`, `get-meta` for discovery, and the breaking-change check in CI. The change-module engine waits for the first real breaking change; the header and the pins exist from the start, so the engine never has to invent an API version for the time before versioning.
- Public REST with OpenAPI; first MCP release with safety tiers 1 to 4; API tokens intersected with the owner's live grants. With it, the draft rules of ADR 0017: tier 2 split, Drafts and their page, the channel on every write, the permission rule layers and modes, outside text labelled in tool results. With it too, the named toolsets, the read-only mode, and authorization managed by the identity provider ([API and MCP surface](api-surface.md), MCP; ADR 0017, section 9). With it, ADR 0017's MCP core: any outside agent drafts under the permission rules and the record shows it, a person confirms any open Draft on their Assignment from the emailed page or a card, and outside clients never decide a judgement. It comes before hosted Agents (owner, 2026-10-13), since it serves the agents customers already have, works in every profile, and builds the Drafts and permission rules hosted Agents need anyway.
- The workspace's first slice (ADR 0021), right after: typed references from a reason, Comment, or page to a Policy version span, an Evidence Version span, or a Decision, and on each cited item the list of what cites it; filters by Attribute value on `list-cases` and every question asked toward a Decision stored so it replays as of then; working text for memoranda, determinations, and minutes, kept as Documents with every revision and its authors, one writer at a time with suggestions arriving as Drafts, frozen into a Version only when its references resolve. It needs no model of OfRecord's.
- The fixed rule ([ADR 0002](adr/0002-pure-engine-verification-on-save.md), section 7): a Decision made with no model, in every profile, boundary installs included.
- Teams approvals, moved from Phase 4 (ADR 0018, Context and section 4): OfRecord's chat port and core (the approval card from the emailed page's content, a chat identity connected once or the same Entra tenant, clicks as retry-safe jobs, `decide` under the Case lock, every copy rewritten, "Recording your decision…" until confirmed); the bot with Universal Actions, commercial and GCC first, then Azure Government; boundary installs get a Teams tab and Graph notifications and no Approve button.
- Slack approvals, right after Teams (ADR 0018, section 4): one more adapter on the same chat port and core, `slack.com` or `slack-gov.com` by profile; SaaS ships one Marketplace app, and agency Slack work waits on Slack's or counsel's reading of the Marketplace terms for single-tenant installs.
- Power Platform custom connector generated from OpenAPI, for GCC, GCC High, and DoD tenants, generated against a pinned API version (ADR 0018, section 5).
- Microsoft Graph document source adapter; Drive and Box by demand.
- Operational reporting: `run-report` and `query-sql` over tenant-scoped views, with `as_of`; a report as of an instant gives the same bytes each time it runs and reflects the Policy versions in force then; per Process, what the product saved, from the history: time from open to Decision, deadlines met, and time to export an Audit package.
- Templates: Subaward monitoring and Single audit follow-up under 2 CFR 200 shipped on 2026-10-10 (`packages/service/src/templates`; their research in [research notes](research/subrecipient-monitoring.md) and their choices in [DECISIONS.md](../DECISIONS.md)); next, subcontract and vendor approval, 8(a) compliance (subcontract files against the purchasing-review criteria, consent to subcontract, and the self-performance ledger per contract, option, and order), purchase request variants per segment.

## Phase 3: automation and AI

- DocuSign and Granola notes as Evidence sources (ADR 0018, section 5). Sooner when a customer asks.
- Automations: triggers (Requirement opened or overdue, Evidence added, fact changed, schedule, inbound email, webhook), conditions, actions (notify, assign, set fact, add Evidence, request Evidence, call webhook, start Case, decide a submission or acknowledgement only).
- Agents (ADR 0017): the Agent Actor with goal, bounded tools, Policies to cite, budget, Sponsor, and version; Drafts addressed to the people a Requirement asks; the registry field saying what an Agent never does, only drafts, or may do inside an Envelope; the Agent act row from its first migration. They draft for people to confirm, and act by themselves, reviews and approvals included, only inside a Process version's Envelope and under an Organization permission rule a second person confirmed, after proving themselves against blind decisions on that Requirement, and on a judgement only once the rule names the customer's auditors who accepted it. A Run that read outside text drafts unless a Process version allows otherwise under such a rule; the Outcomes `DECISIONS.md` names stay Drafts; waiving and overriding are never theirs. Submissions and acknowledgements first, then one review Requirement. Runs retained with the Case by reference and hash, not prompts verbatim. Checks on what is submitted are not Agents and ship earlier, in the assisted submission slice.
- Model: text completion joins the typed decisions the assisted submission slice ships; adapters run in the API process, provider and region per profile, zero retention; unavailable in profiles without an authorized endpoint. A gateway service is weighed when a second consumer arrives or a profile requires one egress point, and holds no task logic (ADR 0009).
- The assistant (ADR 0017): helps a person with anything the API reaches, as that person, through the MCP tools; drafts what is sensitive; labels its text; unavailable without a text adapter.
- Knowledge base: Policies and Organization documents indexed; `explain-requirement` and `ask-knowledge-base` answer only with citations.
- Authoring: `import-tracker` first, leading Phase 3, since historic Cases give the baselines the test's measures start from ([Product principles](product-principles.md)): from XLSX or CSV, a runnable Process with historic rows as closed Cases queryable `as_of`, and open applications gathered offline as new Cases with `channel = import`; then `draft-process`, `draft-form`, `draft-report`; a conversational first run. All proposals until saved; `draft-process` on a bypassable mandatory review returns a flagged definition; saving verifies and records the source.
- Compliance reporting: Report templates mapping Case data to fields with the Policy satisfied; a Filing is a Case in a Process, so it cannot be sent until its Process completes, and its approval is in history; Schedules; failed scheduled reports raise an Assignment. Filings are the only artifact that crosses a deployment.
- Point-in-time reporting: every Report, Filing, and SQL query accepts `as_of` and is deterministic; every Export is stamped with `as_of`, Actor, filters, and version and is logged.
- Documents: Packages as versioned manifests for Filings; electronic signature and external issuance as Version events; retention, holds, and disposition as a policy layer, with the purge a profile's retention default waits on ([Security](security.md), Retention); PDF conversion, embeddings, summaries as Renditions; several writers at once on working text (one writer ships in Phase 2; [Client architecture](client-architecture.md), The workspace).
- Relationships between Parties: a typed relationship, such as descendant of or subsidiary of, with its own Evidence.
- Templates: board resolution, scholarship or benefit application, shareholder enrollment and stock transfers, IRB review, contract clearance.

## Phase 4: deployment shapes and integrations

- Infrastructure profiles for the federal civilian and IL5 boundaries; allowed-service lists; adapter exclusion at build; the deployment kit with control statements written to the FedRAMP High baseline.
- Microsoft Graph mail. Teams approvals moved to Phase 2 (ADR 0018, Context).
- Views as the source of custom screens; process migration tooling.

## Later

- A vendor-hosted government SaaS shape at FedRAMP High on Assured Workloads, through a sponsoring agency and, where it shortens the path, an already-authorized hosting platform.
- Zapier and Make apps from the same generated definition as the Power Platform connector, SaaS only, when a SaaS customer asks (ADR 0018, section 5).
- The private app platform (ADR 0018, section 6): signed declarative bundles whose UI is drawn only through `@ofrecord/ui`, logic on the developer's backend (SaaS) or as WebAssembly functions OfRecord runs, approved per version by the Organization's own administrator, reviewed by OfRecord only when listed publicly, every bundle signed, a kill list over every app, boundary installs importing bundles as files. Private apps per Organization come first, for connectors and state-specific templates, drawn in two places: a panel on the Case and an action that opens a dialog OfRecord draws. With them, an App's manifest names its API version and the operations and features it requires, and installing it on a deployment that lacks one is refused before anything runs; the deployment kit's upgrade check lists every credential that used an API version below the new oldest (ADR 0019). Then WebAssembly functions in every shape and a public directory. Never plugins with access to the page.

## Integrations in build order (ADR 0018)

1. The App Actor and Installations (Phase 2).
2. Signed webhooks with three-day retries, REST Hooks, and `external_ref` on `start-case` (Phase 2).
3. MCP as ADR 0017, with named toolsets, a read-only mode, and authorization managed by the identity provider, and ADR 0017's MCP core, through which outside agents act as their Member (Phase 2).
4. Teams (Phase 2, moved from Phase 4).
5. Slack (Phase 2, right after Teams).
6. The Power Platform custom connector generated from OpenAPI (Phase 2, late).
7. DocuSign and Granola notes as Evidence (Phase 3, or sooner on demand).
8. Zapier and Make, SaaS only (on demand).
9. The private app platform; then WebAssembly functions and a public directory (Later).
