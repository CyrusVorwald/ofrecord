# Build brief (original)

The statement of intent the project started from. The specifications in `docs/` supersede it where they overlap: Steps became Requirements, the workflow net became the obligation model, the firing log became the case history, Submissions became Filings, and federal delivery is sequenced per ADR 0005. Its customer list, non-goals, reporting jobs, automation and AI surface, templates, and acceptance criteria remain the requirements for the phases not yet specified; see `docs/roadmap.md`. Its Agent rule (Agents propose, humans decide; a Review gate on every decision) is superseded by [ADR 0013](../adr/0013-people-and-agents-decide.md), section 11, under which an Agent may act inside an Envelope and under a confirmed permission rule.

---

## 1. What this is

A system of record for reviews and approvals: any process where a request must move through named people in a required order, with evidence attached, under rules someone else wrote, and where someone will later need to prove it happened correctly.

The one-sentence test for every feature: **does this help an organization run a review-and-approval process that an auditor will accept?** If not, it does not belong in the product.

**Customers, in order of priority:**

1. A corporate parent with many subsidiaries (purchasing approvals, subcontract approvals, compliance sign-offs, shareholder benefit programs)
2. Small organizations that receive government grants and must monitor sub-recipients under uniform grant guidance (2 CFR 200)
3. US federal agency offices (deployed inside the agency's cloud boundary)
4. State and local governments administering pass-through federal funds
5. Commercial compliance-heavy organizations (research compliance/IRB, regulated manufacturing)

**Non-goals (do not build):** general CRM, project management, chat, document editing, general-purpose AI assistant, email/calendar ingestion, contact enrichment, outbound email sequences.

---

## 2. User-facing primitives

These are the nouns users see. Use these names in the UI, API, and code. Do not expose engine concepts (Section 3) to users.

### Data layer (modeled on Attio's data model; copy it closely)

- **Organization** — the tenant and the isolation boundary. Organizations form a tree with two kinds of edge (see Section 2a): ownership and monitoring.
- **Project** — the container inside an Organization (a grant program, a department, a subsidiary's purchasing function, a research unit). Holds Processes, Cases, Records, Reports, and its own membership. The authorization boundary. See Section 2a.
- **Object** — a user-definable type (e.g. "Subaward", "Purchase Request", "Protocol"). One built-in Object: **Party** (a person or organization, internal or external). No other built-in Objects.
- **Record** — an instance of an Object.
- **Attribute** — a typed field on an Object or a Process. Types: text, number, currency, date, timestamp, checkbox, select, multi-select, rating, email, phone, location, record reference, actor reference, file. Properties: required, unique, multi-value, default value, archived.
- **Attribute value** — every value carries `active_from`, `active_until`, and `created_by_actor`. Values are never overwritten; a new value closes the old one. Historic values are queryable. This is value-level audit and is non-negotiable.
- **Actor** — who did something: a Member, an External Participant, an Agent, an Automation, an API token, or the System. Every write is attributed to an Actor.

### Process layer

- **Process** — a versioned definition of a review-and-approval workflow, plus all Cases running under it. Has its own Attributes (fields that exist only while a Record is in this Process). Analogous to Attio's List, but the process definition is first-class and versioned.
- **Case** — a Record going through a Process. Analogous to Attio's Entry. A Case always knows which Process version it runs under.
- **Step** — something that must happen in a Process: a review, an approval, a signature, a form, an evidence upload, a decision. Users define a Process as Steps connected by order (sequential, parallel branches, joins, conditional branches, loops back to earlier Steps).
- **Step rules** — declared on each Step:
  - who may complete it: a Role, specific Members, a Party attribute on the Record (e.g. "the sub-recipient's contact"), or an Agent
  - what it requires: Forms to fill, Evidence to attach, Policies to cite
  - constraints: separation of duties ("completer of this Step ≠ completer of Step X", "N distinct completers"), deadlines, escalation on overdue
  - outcomes: named decisions (Approve / Return / Reject / Escalate...) each leading to a next Step or to a terminal state
- **Stage** — what a user sees as a Case's current status. A Case can be in several Stages at once (e.g. "Legal review" and "Budget review"). Display only; derived from the engine.
- **Assignment** — a Step waiting on a specific Actor, with a deadline. Completing an Assignment advances the Case. This is the user's to-do item. Analogous to Attio's Task.
- **Form** — a versioned schema for structured input, used for intake and for Step questionnaires.
- **Evidence** — a File or Form response bound to the completion of a specific Step on a specific Case. Evidence is not merely "attached to the Record"; it belongs to a Step completion.
- **Policy** — a versioned governing text (a regulation section, an agency directive, an internal policy clause). Steps cite Policies. A completed Step records which Policy version it satisfied.
- **Decision** — the outcome chosen when a Step is completed, by whom, when, with what Evidence, citing which Policy versions. Immutable.
- **Audit package** — a generated, exportable bundle for one Case or a set of Cases: every Decision, every Evidence item, every Attribute change, every Actor, every Policy version, in an order and format an auditor can read without reformatting. Formats: PDF and a machine-readable JSON/CSV bundle.
- **Comment**, **File**, **Webhook**, **Member**, **Role**, **View** (saved filter/sort/columns over Cases or Records) — as in Attio.
- **External Participant** — an Actor who is not a Member: a sub-recipient, vendor, applicant, or village organization. Can see and act only on Cases they are a party to, via emailed magic links or a minimal portal. External Participants are not licensed seats.

### Automation layer

Two distinct things, named by who acts:

- **Automation** — deterministic: Trigger → Conditions → Actions.
  - Triggers: Case entered Stage, Assignment created/overdue, Form submitted, Evidence received, Attribute changed, schedule, inbound email to a Case address, webhook received.
  - Actions: notify, assign, set Attribute, attach File, request Evidence, call webhook, create Case, complete a Step *only if the Step's rules allow a non-human completer*.
- **Agent** — an AI Actor with a goal, a bounded tool set, a Policy set it must cite, and a budget (time, tokens, retries). Agents *propose*; humans *decide*.
  - Tools an Agent may have: read Case data, read Policies, search Files/Evidence, draft text, fill a Form, run an Automation, ask a human a question. Never: complete a decision Step.
  - Agent output lands as Evidence on a Step that a human still completes (a **Review gate**). This is the default for every Step that is a decision; it cannot be disabled for decision Steps.
- **Run** — one execution of an Automation or Agent on one Case: inputs, outputs, tool calls, cost, status, errors. Users open a Run to see what happened. Runs are retained with the Case.
- **Knowledge base** — the set of Policies plus organization documents, indexed so Agents and users can ask "what does this Step require and why" and get an answer grounded in cited Policy text. This is the only user-facing AI surface besides Agents.

---

## 2a. Tenancy

**Organization** is the tenant: a legal entity, the thing that signs a contract, the isolation boundary. **Project** is the container inside an Organization and the authorization boundary. Every row carries both `organization_id` and `project_id`. Row-level security enforces both.

### Organization tree: two edge types

- **Ownership edge** (parent corporation → subsidiary → office). One legal family. The parent has visibility into children by default, governed by Role. Roll-ups are complete.
- **Monitoring edge** (pass-through → sub-recipient; funder → grantee). Different legal entities. The monitoring Organization sees *only* what the monitored Organization has shared: Cases it is party to (via Share) and Submissions sent up. Nothing else, and the monitored Organization can see exactly what has been shared. Roll-ups over monitoring edges contain only shared data.

The edge type is stored on the relationship and drives permissions. A UI that draws both as parent/child must still label them differently.

### Organization-level vs Project-level

Owned by the Organization and shared into Projects: Parties, Policies, Members, Roles, the document library, Report templates. A Project may add its own Parties and Policies and may restrict which Organization-level ones it uses. Owned by the Project: Processes, Cases, Records (of Project-scoped Objects), Reports, Automations, Agents, Views. Objects may be defined at either level.

### Cross-Organization participation: Share

A Case has exactly one owner: the Project it was started in. Another Organization participates through a **Share**: a scoped grant of access to that Case, listing which Steps, Attributes, Evidence, and Comments the recipient may see and act on. A Share to a tenant Organization appears in that Organization's workspace as an inbound Case; a Share to a non-tenant goes to an External Participant instead. Same mechanism, two audiences. Shares are logged; revoking one is a firing.

### Deployment shapes and tenancy

- SaaS: many Organization trees per deployment.
- Single-tenant (federal civilian boundary, IL5): exactly one Organization tree per deployment (the agency and what it monitors).
- A monitoring edge may cross deployments (a sub-recipient on SaaS reporting to an agency in a boundary) **only via Submissions** (Section 3b). Live Shares never cross a deployment boundary.

### Naming note

"Project" is the working term. If early customers are grants-heavy, "Program" may fit better; treat it as a one-word rename.

---

## 3. Engine (internal; never user-facing)

A Process definition compiles to a **workflow net** (a Petri net with a single source place and single sink place).

- Steps → transitions. Connections between Steps → places. Parallel branches, joins, conditional branches, and loops map to standard workflow-net patterns.
- A Case's state is a **marking**. Stages are the labeled places currently holding tokens.
- Step rules compile to **transition guards**: eligible Actor, required Evidence/Forms present, separation-of-duties constraints satisfied, Policy citations present.
- Deadlines compile to **timers** on places; escalation is a timed transition.
- Completing an Assignment fires a transition. Every firing is written to an append-only **firing log**: Case, Process version, transition, Actor, marking before, marking after, Decision, Evidence IDs, Policy version IDs, timestamp, Run ID if an Automation/Agent was involved.
- Agents and Automations are Actors in the net. Separation-of-duties guards apply to them exactly as to humans.

**Verification on save.** When a Process version is saved, the engine checks and reports in plain language:

- Soundness: every Case can reach a terminal state; no dead transitions; no deadlock; proper completion (no tokens left behind).
- Declared constraints hold on every path: required Steps cannot be bypassed; separation-of-duties is satisfiable; no path reaches a terminal "approved" state without the Steps marked as mandatory.
- The report is the *only* place formal properties surface, and it surfaces as sentences ("Every case reaches a final decision." / "Warning: a case can be approved without passing Legal review on the path Intake → Budget → Approve.").

**Versioning and migration.** In-flight Cases continue on their Process version. A new version may offer a migration map (old place → new place); Cases migrate only by explicit action, logged as a firing.

**Two sources of truth, joined, never merged.** The firing log is the truth for *process* history. Attribute value history is the truth for *data* history. The Audit package joins them. Neither store should try to be both.

---

## 3a. MCP and API surface (the agentic platform)

The product exposes one hosted MCP endpoint and one REST API. They share a single service layer, and the product's own Agents and Automations call the same tools external MCP clients do. Any capability not reachable through this surface is a bug.

**Model (copy from Attio's hosted MCP):** OAuth as the user (no API keys for MCP; scoped API tokens for integrations); MCP safety annotations (reads auto-approved, writes request confirmation); tiered per-tenant rate limits by tool group; human-readable responses. All calls attributed to an Actor and, for MCP, to the client application.

### Tool groups

**Data** (as Attio): `list-objects`, `search-records`, `list-records`, `get-records-by-ids`, `create-record`, `update-record`, `upsert-record`, `list-attribute-definitions`, `get-record-history` (temporal attribute values). No `merge-records`; provide `link-duplicate` instead — merging destroys history.

**Processes and Cases:** `list-processes`, `get-process` (Steps, rules, current version, verification summary), `list-process-versions`, `list-cases` (filter by Process, Stage, assignee, overdue, Party), `get-case` (Stages, open Assignments, Evidence, Decisions), `start-case`, `get-case-history` (the firing log for one Case), `migrate-case` (to a new Process version; confirmation required).

**Assignments:** `list-assignments` (mine, my team, by Case, overdue), `get-assignment`, `complete-assignment` (see safety tiers), `reassign-assignment` (where the Step's rules permit), `request-evidence` (creates an Assignment for a Party or External Participant).

**Evidence and Forms:** `attach-evidence` (File or Form response bound to a Step on a Case), `list-evidence`, `get-evidence`, `get-form`, `submit-form`.

**Policies and knowledge:** `list-policies`, `get-policy` (with version), `search-policies` (semantic, returns cited passages), `explain-step` (what a Step requires and why, grounded in its cited Policy text; the knowledge base's primary tool), `ask-knowledge-base` (question over Policies and Organization documents; every answer returns citations, never an uncited answer).

**Process authoring:** `draft-process` (natural-language description in, draft Process definition plus verification report out; nothing is saved), `check-process` (submit a definition, get the plain-language verification report), `save-process-version` (confirmation required; runs verification and refuses to save a version with blocking findings).

**Audit and reporting:** `generate-audit-package` (one Case or a filter; PDF + JSON bundle), `run-report` (aggregate over Records or Cases: counts, sums, averages, grouped), `query-sql` (read-only SQL over the tenant's Records, Cases, Decisions, Evidence metadata, and Policies; tenant-scoped views only).

**Collaboration:** `create-comment`, `list-comments`, `list-comment-replies`, `delete-comment` (own comments only), `search-comments` (semantic).

**Automation and Agents:** `list-automations`, `get-automation`, `trigger-automation` (confirmation required), `list-agents`, `get-agent`, `run-agent` (confirmation required; result lands as Evidence at a Review gate), `list-runs`, `get-run` (inputs, outputs, tool calls, cost, status).

**Organization:** `whoami`, `list-members`, `list-roles`, `list-organizations` (the tree the user can see), `get-rollup` (monitoring roll-up for a parent over its children), `invite-external-participant`, `send-participant-request`.

**Events:** `list-event-types`, `subscribe` (webhook), and a streaming endpoint on the REST API so external agents react to events rather than poll. Event types include every firing, Assignment creation/overdue, Evidence received, Run completed, and Process version saved.

### Safety tiers (this is where the model differs from Attio)

1. **Reads** — auto-approved.
2. **Data writes** (Records, Comments, Files, non-decision Forms) — request confirmation, as Attio.
3. **Non-decision Step completion** (attach, acknowledge, submit a form) — request confirmation; the firing records the Actor and the channel (`via <client>`).
4. **Decision Step completion** — permitted only when the authenticated user is an eligible human completer under the Step's rules; requires explicit confirmation that names the Case, the Step, and the Decision; the firing records the human as Actor and the client as channel. Organizations can disable tier 4 over MCP entirely. **An Agent or API token acting under its own identity cannot complete a decision Step through any surface.** Separation of duties applies to Agents exactly as to humans; this is enforced by the engine's guards, not by the API layer alone.

### Excluded on purpose

No email, calendar, meeting, or call-recording tools; no contact enrichment; no outbound sequences; no cross-tenant queries. The MCP never holds mailbox read scopes. Inbound email reaches the system only through Case mailboxes it owns.

### REST API conventions

Versioned from day one; OpenAPI spec generated from the same definitions as the MCP tools; idempotency keys on all writes; bulk endpoints for Records and Cases; cursor pagination; every response carries the Actor and tenant; rate limits mirror the MCP tiers.

---

## 3b. Reporting

Three distinct jobs. Do not blur them.

### 1. Operational reporting (for the people running processes)

Throughput, cycle time per Step, overdue Assignments by Actor, workload by reviewer, bottlenecks by Stage, volume by Party or Organization. Delivered through `run-report` (aggregate: counts, sums, averages, grouped) and `query-sql` (read-only, tenant-scoped views). Must be fast; nothing here is differentiating.

### 2. Compliance reporting (for the level above)

Structured submissions on a schedule, with required fields drawn from completed Cases: performance reports, financial reports, SEFA support, monitoring summaries, board packages.

- **Report template** — a versioned schema plus a mapping from Case/Record data to fields, with the Policy it satisfies. Ships with the product for common federal forms; customers add their own.
- **Submission** — a produced report going up a monitoring or ownership edge. **A Submission is itself a Case in a Process** (prepare → review → approve → send), so the approval of the report is in the firing log. On send, the Submission appears in the receiving Organization's roll-up. Submissions are the only artifact that may cross a deployment boundary.
- **Schedule** — when a Report or Submission is produced, for which period, delivered to whom.

### 3. Point-in-time reporting (for auditors)

Every Report, Submission, and SQL query accepts `as_of` (default: now). Because Attribute values are temporal and the firing log is append-only, a report run `as_of` any past date reproduces exactly what was true then, including the Policy versions in force. Results are deterministic. This is the reporting face of the Audit package and must be a first-class parameter everywhere, not a mode.

### Primitives

- **Report** — a saved definition: metrics, dimensions, filters, `as_of`, owner, sharing.
- **Report template**, **Submission**, **Schedule** — as above.
- **Export** — CSV, XLSX, PDF. Every export is stamped with `as_of`, Actor, filters, and Report version, and is logged.

### Rules

- Every number is traceable: from any aggregate, click through to the Cases and Decisions that produced it. Reports are views over the same data auditors get. There is no separate reporting store that can drift.
- Reports respect tenancy exactly as the UI does: a monitoring Organization's report over a child contains only shared data.
- Scheduled reports that fail to produce raise an Assignment to their owner; silence is not allowed.

### MCP/API tools (add to Section 3a)

`list-reports`, `get-report`, `run-report` (with `as_of`), `save-report`, `list-report-templates`, `get-report-template`, `create-submission` (starts the Submission Case), `list-submissions` (sent, received, due), `get-submission`, `list-schedules`, `create-schedule`, `export-report`. `query-sql` gains `as_of`.

---

## 3c. Configuration, onboarding, and customization

This is not a general app builder. Users never generate code or free-form UI. Every AI-assisted action produces first-class objects the product already has (Objects, Attributes, Processes, Forms, Policies, Reports, Views), and the engine's checks apply to all of them. That constraint is what keeps the product auditable.

### AI-assisted authoring (four verbs)

- **Describe a process, get a process.** `draft-process`: natural-language description in; Steps, rules, Forms, Policy citations, and the verification report out. The user finishes in the process editor.
- **Bring your spreadsheet.** The primary onboarding path for organizations running approvals in spreadsheets, SharePoint lists, and email. Upload the tracker in use today (XLSX/CSV; later a SharePoint list or a mailbox export to a Case address). The system proposes: Objects and Attributes from columns and their observed types; a Process from the status column, date columns, and notes; Parties from name/email columns; a first Report from whatever the tracker was summarizing. Historic rows import as closed Cases with their history preserved as Attribute value history, so `as_of` reporting works from day one.
- **Describe a report, get a report.** Natural language to a saved Report or Report template over tenant-scoped views.
- **Describe a form, get a form.** Intake and Step questionnaires.

All four are proposals until saved; saving runs verification and records the Actor and the source (description text, uploaded file) with the version.

### First-run experience

A conversation, not a blank canvas: "What are you trying to keep track of?" The system drafts Objects, a Process, Forms, and a first Report, shows the verification report in plain language, and asks the three or four questions where it had to guess. The user lands in the editor with a working process and sample Cases.

### The editors

- **Process editor**: a table of Steps and their rules (who, requires, constraints, outcomes, next), not a drag-and-drop canvas. Diagrams are generated from the definition for review and never edited directly. The verification report is always visible and updates on every change.
- **Form editor**, **Report editor**, **Object/Attribute editor**: same pattern, structured tables with AI-assisted fill-in.

### Where UI flexibility lives

- **Views**: saved filters, columns, grouping, sorting, and layouts over Cases and Records, per Project, shareable. This is where "custom screens" come from.
- **Portal pages** for External Participants: generated from Forms and Shares, themed per Organization (logo, colors, wording). Configurable, not designable.
- **App SDK** (Phase 4 or later): sandboxed, versioned, reviewed extensions built by partners (ERP connectors, state-specific Report templates, integrations). The mechanism for partner- and customer-specific needs without shipping their code in the core.

### Non-goals

No generated code, no free-form page builder, no custom scripting inside the tenant, no UI that the verification report and the Audit package cannot account for.

### MCP/API tools (add to Section 3a)

`import-tracker` (file in; proposed Objects, Process, Parties, Report, and an import plan out; nothing saved), `apply-import` (confirmation required), `draft-form`, `draft-report`, `list-views`, `save-view`.

---

## 4. Architecture and deployment

Assumptions (record deviations in `DECISIONS.md`):

- **Single codebase, three deployment shapes:**
  1. Multi-tenant SaaS on Google Cloud (commercial, tribal, small government).
  2. Single-tenant inside a customer's cloud boundary (US federal civilian, FedRAMP High via Google Assured Workloads).
  3. Single-tenant at DoD IL5 (Google Assured Workloads IL5 data boundary). Same code; different infrastructure profile and a stricter allowed-service list.
- **AI provider:** Gemini models via the Google Cloud enterprise AI platform (formerly Vertex AI), using only US multi-regional endpoints and only features authorized for the target boundary. All model calls go through one internal gateway so the provider, region, and boundary can be switched per deployment. Zero data retention settings on. Prompts and outputs are logged to the Run.
- **Identity:** SSO (SAML/OIDC) and SCIM for Members. Magic-link and optional low-friction accounts for External Participants. PIV/CAC-compatible via the customer's IdP in federal shapes.
- **Email:** outbound via the customer's tenant where possible (Microsoft Graph `Mail.Send`, Google Workspace) with Adaptive Card / actionable approvals in Outlook and Teams. Inbound only to system-owned Case mailboxes. Never request mailbox read scopes on user mailboxes.
- **Low-bandwidth first:** the External Participant portal and the approver experience must work on a phone over a poor connection. Server-render where possible; minimal JS on those surfaces; every approval action must be completable from an email.
- **Data residency and isolation:** per-tenant encryption keys (CMEK where the platform supports it), tenant ID on every row, row-level security, no cross-tenant queries except parent→child roll-ups explicitly modeled in the Organization tree.
- **Audit logging:** application-level audit log plus platform audit logs; both exportable. Immutability of the firing log enforced at the storage layer (append-only table, no UPDATE/DELETE grants for the app role).
- **API-first:** every UI action is an API call. REST with an OpenAPI spec; webhooks for every event type. The API is versioned from day one.
- **Stack:** your choice, subject to the above. Prefer boring, well-supported components with clear FedRAMP/IL5 paths (managed Postgres, managed Kubernetes or Cloud Run, object storage). Document the allowed-service list per deployment shape.

---

## 5. Templates (ship with the product)

Processes, Forms, and Policies that a new Organization can enable in one click. Build these after the core is stable; they are what make the product usable without an implementation team:

1. Sub-recipient monitoring under 2 CFR 200 (risk assessment, subaward agreement, reporting, monitoring visit, closeout)
2. Purchase request with tiered approval thresholds
3. Subcontract / vendor approval
4. Board resolution
5. Scholarship or benefit application (intake → eligibility → committee → award)
6. Research protocol / IRB review (initial, amendment, continuing review)
7. Contract clearance (a document routed for required reviews before signature)

Each template includes: the Process definition, its Forms, the Policies it cites (with real citations), a sample Audit package, and the engine's verification report.

---

## 6. Build order

Deliver in this order. Each phase must be usable on its own.

**Phase 1 — Core (usable by one organization)**
Organization, Object, Record, Attribute (with value history), Actor, Member, Role, File, Comment. Process, Case, Step, Step rules, Stage, Assignment, Form, Evidence, Policy, Decision. The engine with verification-on-save and the firing log. Email notifications with click-to-approve. Audit package (PDF + JSON). One template (purchase request). SSO. Process editor with live verification report.

**Phase 2 — Outside the walls**
External Participant, magic-link portal, Case mailboxes (inbound email), Organization hierarchy with roll-ups, Webhooks, public API + OpenAPI, SCIM. First MCP release: Data, Processes/Cases, Assignments, Evidence, Policies, Audit tools with safety tiers 1–4. Templates 1–3. Tenancy: Organization tree with both edge types, Projects, Shares. Operational reporting (`run-report`, `query-sql`).

**Phase 3 — Automation and AI**
Automation (Triggers/Conditions/Actions), Run, the model gateway, Knowledge base, Agent with tool set and Review gate. Templates 4–7. First-run conversational setup, `draft-process`, `import-tracker`, `draft-form`, `draft-report`. Compliance reporting: Report templates, Submissions as Cases, Schedules, `as_of` on every report and query. MCP endpoint and REST API reach full coverage of Section 3a, including `draft-process` and `check-process`.

**Phase 4 — Deployment shapes**
Infrastructure profiles for Assured Workloads FedRAMP High and IL5; allowed-service lists; Microsoft Graph and Teams integrations; Views and reporting; process migration tooling.

---

## 7. Acceptance criteria (must all be true before Phase 1 is "done")

- A non-technical admin can define a Process with parallel reviews, a separation-of-duties rule, and a mandatory Step, and the verification report correctly flags a version where the mandatory Step can be bypassed.
- Every completed Step produces a Decision with Actor, Evidence, and Policy version, and the Audit package for that Case reproduces the full history without any manual editing.
- An approver can complete an Assignment from an email on a phone without logging into the app.
- Changing an Attribute value never destroys the previous value; historic values are queryable via API.
- A Process version change does not affect in-flight Cases until migrated; migration appears in the firing log.
- The app role in the database cannot UPDATE or DELETE rows in the firing log.
- Through the MCP, an API token acting as an Agent cannot complete a decision Step on any Case, and a human user completing one through an MCP client produces a firing that names both the human and the client.
- `draft-process` on a description containing a bypassable mandatory review returns a definition whose verification report flags it.
- A monitoring-edge parent cannot see any Case, Record, or Attribute of a child that has not been shared with it, via UI, API, MCP, or SQL; an ownership-edge parent can, subject to Role.
- A report run with `as_of` set to a past date returns identical results on repeated runs and reflects the Policy versions in force on that date.
- A Submission cannot be sent without completing its Process, and its approval appears in the firing log.
- Importing a spreadsheet tracker with a status column produces a runnable Process and closed Cases whose historic status changes are queryable `as_of` past dates.
- No user-facing string, API field, or documentation page contains the words "Petri", "place", "transition", "token", or "marking".

---

## 8. Working conventions

- Keep `DECISIONS.md` (choices made where this brief was silent or was overridden, with reasons) and `OPEN_QUESTIONS.md` (things only the product owner can answer). Do not block on open questions; make the reversible choice and move on.
- Write the OpenAPI spec and the data model before the UI.
- Every feature ships with its tests and with its Audit-package implications considered.
- When in doubt, ask: *does this help an organization run a review-and-approval process that an auditor will accept?*
