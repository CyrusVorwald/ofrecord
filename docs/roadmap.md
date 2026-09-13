# Roadmap

Capabilities beyond Phase 1, one or two lines each, so their requirements are not lost before their specifications are written. Each becomes a specification when its phase starts, written against a running system.

## Phase 2: outside the walls

- External Participants: magic-link portal, server-rendered, themed per Organization; Shares to non-tenants.
- Organization tree with ownership and monitoring edges, Shares, roll-ups; the monitoring isolation test.
- Case mailboxes: inbound email only to system-owned addresses; never mailbox read scopes on user mailboxes.
- Escalation on overdue Requirements: an additional Assignment to a named assignment policy after a delay; never a state change.
- Webhooks for every event type, signed, retried; the SSE stream.
- Public REST with OpenAPI; first MCP release with safety tiers 1 to 4; API tokens intersected with the owner's live grants.
- Microsoft Graph document source adapter; Drive and Box by demand.
- Operational reporting: `run-report` and `query-sql` over tenant-scoped views, with `as_of`.
- Offices and office authority, delegation, vetoes and override, Conditions, rule tables, claim, `reopen-case`.
- Templates: sub-recipient monitoring under 2 CFR 200, subcontract and vendor approval, purchase request variants per segment.

## Phase 3: automation and AI

- Automations: triggers (Requirement opened or overdue, Evidence added, fact changed, schedule, inbound email, webhook), conditions, actions (notify, assign, set fact, add Evidence, request Evidence, call webhook, start Case, decide a submission or acknowledgement only).
- Agents: goal, bounded tools, Policies to cite, budget; output lands as Evidence at a review a human decides; never a review or approval Decision. Runs retained with the Case, prompts and outputs verbatim.
- Model gateway: one internal gateway, provider and region per profile, zero retention; unavailable in profiles without an authorized endpoint.
- Knowledge base: Policies and Organization documents indexed; `explain-requirement` and `ask-knowledge-base` answer only with citations.
- Authoring: `draft-process`, `draft-form`, `draft-report`, `import-tracker` from XLSX or CSV with historic rows as closed Cases and `as_of` history; a conversational first run. All proposals until saved; saving verifies and records the source.
- Compliance reporting: Report templates mapping Case data to fields with the Policy satisfied; a Filing is a Case in a Process so its approval is in history; Schedules; failed scheduled reports raise an Assignment. Filings are the only artifact that crosses a deployment.
- Point-in-time reporting: every Report, Filing, and SQL query accepts `as_of` and is deterministic; every Export is stamped with `as_of`, Actor, filters, and version and is logged.
- Documents: Packages as versioned manifests for Filings; electronic signature and external issuance as Version events; retention, holds, and disposition as a policy layer; PDF conversion, embeddings, summaries as Renditions; structured work products authored as Forms with rich-text fields.
- Templates: board resolution, scholarship or benefit application, IRB review, contract clearance.

## Phase 4: deployment shapes and integrations

- Infrastructure profiles for the federal civilian and IL5 boundaries; allowed-service lists; adapter exclusion at build; the deployment kit with control statements written to the FedRAMP High baseline.
- Microsoft Graph mail and Teams integrations with actionable approvals.
- Views as the source of custom screens; process migration tooling.

## Later

- A vendor-hosted government SaaS shape at FedRAMP High on Assured Workloads, through a sponsoring agency and, where it shortens the path, an already-authorized hosting platform.
- App SDK: sandboxed, versioned, reviewed partner extensions for connectors and state-specific templates.
