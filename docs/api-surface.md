# API and MCP surface

**Purpose.** One service layer, exposed as a versioned REST API and a hosted MCP endpoint. Every UI action is an API call; the product's own Agents and Automations call the same operations external clients do. Any capability not reachable through this surface is a bug. This document fixes conventions, the operation catalog with safety tiers, and the event catalog. The OpenAPI document is generated from code and is not hand-edited. Terms are in the [glossary](glossary.md).

## One registry, three outputs

Every operation is defined once, in code, as a registry entry:

| Field | Meaning |
|---|---|
| `name` | Kebab-case, identical as MCP tool name and as the OpenAPI `operationId` |
| `group` | One of the groups below; drives rate-limit tier and MCP tool grouping |
| `tier` | Safety tier 1–4 |
| `method`, `path` | REST binding |
| `input`, `output` | zod schemas; emitted as JSON Schema for OpenAPI and MCP |
| `permissions[]` | Required permissions from [Tenancy and authorization](tenancy-and-authorization.md) |
| `confirmation` | For tiers 2–4: a template for the human-readable confirmation text the MCP client must show |
| `phase` | 1, 2, or 3; operations from later phases are absent from the surface, not stubbed |
| `description` | One paragraph in plain language; shown to MCP clients and in OpenAPI |

From the registry the build emits the REST router, the OpenAPI 3.1 document, the MCP tool list with safety annotations, and TypeScript client types for the web app. A test asserts that every registry entry appears in all three and that no route exists outside the registry.

## REST conventions

- **Base path** `/api/v1/`. The version is in the path; breaking changes mean `/api/v2/` alongside, never a mutation of v1.
- **Authentication.** Session cookie (web app), `Authorization: Bearer` with an API token, or OAuth access token obtained as a Member (MCP and third-party apps). Magic links authenticate one operation (`complete-assignment`) or a portal session.
- **Tenancy.** Every request is bound to one Organization by the credential. Project is a path parameter on Project-scoped operations (`/api/v1/projects/{projectId}/cases`). Every response envelope carries `actor` (id, kind, display name), `organization_id`, and `channel`.
- **Idempotency.** Every write accepts `Idempotency-Key`. A repeated key with an identical body returns the original response; with a different body it returns 422. Keys are scoped to the Organization and retained 24 hours; firing idempotency keys are retained forever on the firing row.
- **Pagination.** Cursor-based: `?limit=&cursor=`; responses carry `next_cursor` or null. Default limit 50, maximum 500.
- **Filtering and sorting.** Explicit query parameters per operation; no generic query language on REST. `query-sql` is the escape hatch.
- **Bulk.** `POST .../records:bulk` and `POST .../cases:bulk` accept up to 500 items and return per-item results with the same envelope. Bulk operations are tier 2 and never include decision Step completion.
- **Errors.** `{ error: { code, message, details?, request_id } }`. `message` is plain language and safe to show a user. Not-found is returned for rows the caller cannot see, never forbidden, to avoid confirming existence across tenancy lines.
- **`as_of`.** Accepted by every read that returns Attribute values, Cases, Decisions, Reports, or SQL results. Default now.
- **Rate limits.** Per Organization, per tier, per tool group, returned in `RateLimit-*` headers. Defaults in the deployment profile; boundary profiles may disable.
- **Streaming.** `GET /api/v1/events/stream` is Server-Sent Events, resumable from a cursor. Same events as webhooks.

## Safety tiers

| Tier | Applies to | REST | MCP |
|---|---|---|---|
| 1 Read | Every read | Allowed to any credential with the permission | `readOnlyHint: true`; auto-approved |
| 2 Data write | Records, Attribute values, Comments, Files, Views, Forms (non-Step), Shares, Webhooks | Allowed | `destructiveHint: false`; client shows confirmation text |
| 3 Non-decision Step completion | `complete-assignment` on intake and task Steps, `attach-evidence`, `submit-form` on a Step, `request-evidence`, `reassign-assignment` | Allowed | Client shows confirmation text; the firing records the Member as Actor and `mcp:<client>` as channel |
| 4 Decision Step completion | `complete-assignment` on a decision Step, `compensate-decision` | Allowed only to Member and External Participant credentials; API tokens receive 403 before the engine | Confirmation text must name the Case, the Step, and the Outcome; Organization setting `mcp_tier4_enabled` (default true) may turn this off, after which the tool returns a plain-language refusal |

Rules that hold regardless of tier configuration:

- An Agent, Automation, API token, or System Actor cannot complete a decision Step through any surface. The API layer refuses, and the engine's actor-kind guard refuses independently ([Process definition](process-definition.md), Part B).
- Separation of duties applies to non-human Actors on task Steps exactly as to humans.
- Every tier 3 and 4 firing records `channel`. For MCP the channel is `mcp:<oauth-client-id>`; the client's registered display name is shown in history ("via Claude Desktop").
- Confirmation text is generated server-side from the registry template and the request, so clients cannot understate what they are about to do.

## Operation catalog

Columns: tier, phase, and notes. REST bindings follow the pattern `GET /projects/{p}/cases` for lists, `GET .../cases/{id}` for gets, `POST` for creates and actions (`POST .../assignments/{id}:complete`), `PATCH` for updates. Exact paths are in the generated OpenAPI document.

### Data

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `list-objects` | 1 | 1 | Org and Project level, with Attributes |
| `list-attribute-definitions` | 1 | 1 | For an Object or Process |
| `search-records` | 1 | 1 | Full-text over text Attributes plus structured filters |
| `list-records` | 1 | 1 | Filter, sort, `as_of` |
| `get-records-by-ids` | 1 | 1 | Up to 500 |
| `get-record-history` | 1 | 1 | Every Attribute value row, or one Attribute's rows; the temporal API |
| `create-record` | 2 | 1 | Values set with `active_from = now` |
| `update-record` | 2 | 1 | Closes and inserts values; never overwrites |
| `upsert-record` | 2 | 1 | By a unique Attribute |
| `link-duplicate` | 2 | 1 | Replaces merge; both Records keep their history |
| `create-object`, `update-object`, `create-attribute`, `update-attribute`, `archive-attribute` | 2 | 1 | Definition writes; `permissions: *.objects.manage` |

### Processes and Cases

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `list-processes` | 1 | 1 | |
| `get-process` | 1 | 1 | Steps, rules, current version number, verification summary (counts by level) |
| `list-process-versions` | 1 | 1 | Each with its saved verification report |
| `get-process-version` | 1 | 1 | Full definition and report |
| `list-cases` | 1 | 1 | Filter by Process, Stage, assignee, overdue, Party, final state, date range; `as_of` |
| `get-case` | 1 | 1 | Current Stages, `waiting_on`, open Assignments, Evidence, Decisions, Record summary |
| `get-case-history` | 1 | 1 | The Case's history entries; never internal state |
| `start-case` | 2 | 1 | Record id or inline Record values; optional intake Form response |
| `migrate-case` | 2 | 1 | Confirmation names the Case and both versions |
| `compensate-decision` | 4 | 1 | Confirmation names the Case, the Step, the original Outcome, and where the Case returns to |
| `cancel-case` | 2 | 1 | Writes a `cancelled` history entry; final state `closed` |

### Assignments

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `list-assignments` | 1 | 1 | `mine`, `team`, by Case, overdue, by Step |
| `get-assignment` | 1 | 1 | Includes what the Step requires and what is already attached |
| `complete-assignment` | 3 or 4 | 1 | Tier by Step kind. Body: `outcome`, `evidence_ids`, `form_response_ids`, `policy_citations`, `note`. Guard failures return 422 with the plain-language reason |
| `claim-assignment` | 3 | 1 | For unassigned Assignments claimable by any eligible Actor |
| `reassign-assignment` | 3 | 1 | Only where the Step's `allowReassign` permits, or with `assignments.manage` |
| `request-evidence` | 3 | 1 | Creates a task Assignment for a Party or External Participant to attach Evidence to a named activation |

### Evidence and Forms

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `attach-evidence` | 3 | 1 | Binds a File or Form response to a Step activation on a Case |
| `list-evidence`, `get-evidence` | 1 | 1 | |
| `upload-file` | 2 | 1 | Two-step: request a signed upload URL, then confirm; returns `file_id` and `sha256` |
| `get-file` | 1 | 1 | Signed download URL |
| `list-forms`, `get-form` | 1 | 1 | With version |
| `create-form`, `save-form-version` | 2 | 1 | |
| `submit-form` | 2 or 3 | 1 | Tier 3 when bound to a Step activation; tier 2 for standalone intake |
| `get-form-response` | 1 | 1 | |

### Policies and knowledge

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `list-policies`, `get-policy` | 1 | 1 | With version; `as_of` selects the version in force |
| `create-policy`, `save-policy-version` | 2 | 1 | |
| `search-policies` | 1 | 3 | Semantic; returns cited passages |
| `explain-step` | 1 | 3 | What a Step requires and why, grounded in cited Policy text |
| `ask-knowledge-base` | 1 | 3 | Every answer carries citations; an uncited answer is an error |

### Process authoring

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `check-process` | 1 | 1 | Definition in, verification report out; nothing saved |
| `save-process-version` | 2 | 1 | Runs verification; refuses with the report if any finding is blocking; records `source` |
| `create-process` | 2 | 1 | Header only |
| `render-process-diagram` | 1 | 1 | SVG generated from the definition |
| `draft-process` | 1 | 3 | Natural language in; definition plus report out; nothing saved |
| `draft-form`, `draft-report` | 1 | 3 | |
| `import-tracker` | 1 | 3 | File in; proposed Objects, Process, Parties, Report, import plan out |
| `apply-import` | 2 | 3 | Confirmation names counts of Objects, Cases, and Records to create |

### Audit and reporting

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `generate-audit-package` | 1 | 1 | Starts a job; returns a job id; result is a ZIP reference. Logged. |
| `get-audit-package` | 1 | 1 | Status and download URL |
| `run-report` | 1 | 2 | Aggregate over Records or Cases; `as_of` |
| `query-sql` | 1 | 2 | Read-only, tenant-scoped views, `as_of`, statement timeout |
| `list-reports`, `get-report`, `save-report`, `export-report` | 1 / 2 | 2 | Export is logged and stamped |
| `list-report-templates`, `get-report-template` | 1 | 3 | |
| `create-submission`, `list-submissions`, `get-submission` | 2 / 1 | 3 | A Submission is a Case; `create-submission` starts it |
| `list-schedules`, `create-schedule` | 1 / 2 | 3 | |

### Collaboration

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `create-comment` | 2 | 1 | |
| `list-comments`, `list-comment-replies` | 1 | 1 | |
| `delete-comment` | 2 | 1 | Own Comments only; soft delete |
| `search-comments` | 1 | 3 | Semantic |

### Automation and Agents

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `list-automations`, `get-automation` | 1 | 3 | |
| `trigger-automation` | 2 | 3 | Confirmation names the Automation and the Case |
| `list-agents`, `get-agent` | 1 | 3 | |
| `run-agent` | 2 | 3 | Confirmation; result lands as Evidence at a Review gate |
| `list-runs`, `get-run` | 1 | 3 | Inputs, outputs, tool calls, cost, status; prompts verbatim |

### Organization

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `whoami` | 1 | 1 | Actor, Organization, Projects, permissions, channel |
| `list-members`, `list-roles` | 1 | 1 | |
| `list-projects`, `get-project` | 1 | 1 | |
| `list-organizations` | 1 | 2 | The tree the caller can see, edges labeled by kind |
| `get-rollup` | 1 | 2 | Complete over ownership edges; shared data only over monitoring edges; sources labeled |
| `list-shares`, `create-share`, `revoke-share` | 1 / 2 | 2 | |
| `invite-external-participant` | 2 | 2 | |
| `send-participant-request` | 3 | 2 | Emails a magic link for a specific Assignment |

### Events

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `list-event-types` | 1 | 1 | |
| `subscribe`, `unsubscribe`, `list-webhooks` | 2 / 1 | 2 | Webhooks |
| `get-changes` | 1 | 1 | `?since=<cursor>`: the delta endpoint (ADR 0003); auditor-usable |
| SSE stream | 1 | 1 | REST only; not an MCP tool |

### Configuration

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `list-views`, `save-view`, `delete-view` | 1 / 2 | 1 | Delete only own or with `views.manage` |
| `enable-template` | 2 | 1 | Installs a template's Process, Forms, and Policies into a Project |

## Event catalog

Events are rows in `events`, produced in the same transaction as the change they describe, with a per-Organization monotonic `cursor`. Payloads are the public API shapes of the affected entities, never internal state.

| Event type | Emitted when | Payload |
|---|---|---|
| `case.started` | A Case starts | Case summary |
| `case.step_completed` | Any Step completes | History entry (the user-facing firing) |
| `case.decision_made` | A decision Step completes | Decision |
| `case.escalated` | Escalation fires | History entry, new Assignment |
| `case.migrated` | Migration | History entry, both version ids |
| `case.compensated` | Compensation | History entry, compensated sequence |
| `case.ended` | Final state reached | Case summary with `final_state` |
| `case.stage_entered`, `case.stage_left` | Derived per Stage change | Case id, Stage name |
| `assignment.created`, `assignment.claimed`, `assignment.reassigned`, `assignment.cancelled` | | Assignment |
| `assignment.overdue` | Deadline passes (job) | Assignment |
| `assignment.completed` | | Assignment, history sequence |
| `evidence.attached` | | Evidence |
| `form.submitted` | | Form response summary |
| `record.created`, `record.updated` | Value writes | Record id, changed Attribute ids, `active_from` |
| `comment.created`, `comment.deleted` | | Comment |
| `share.granted`, `share.revoked` | | Share |
| `process_version.saved` | | Process id, version number, report summary |
| `run.completed`, `run.failed` | Phase 3 | Run summary |
| `submission.sent`, `submission.received` | Phase 3 | Submission |
| `audit_package.generated` | | Package reference |

Delivery: webhooks (signed with the subscription secret, retried with backoff, dead-lettered after 24 hours and surfaced as an Assignment to the webhook owner), the SSE stream, and `get-changes`. All three read the same rows.

## MCP specifics

- OAuth 2.1 as the user with PKCE; dynamic client registration behind an Organization allowlist. No API keys for MCP.
- Tool annotations: `readOnlyHint` for tier 1; `destructiveHint: false` everywhere (nothing is destructive; history is append-only); `idempotentHint` true for reads and upserts.
- Responses are human-readable text with a structured JSON block, so a model can quote them to a user without reformatting.
- Rate limits per tool group and tier, per Organization, mirrored from REST.
- The MCP endpoint never holds mailbox, calendar, or contact scopes and exposes no tools for them. There is no cross-tenant tool.

## Excluded on purpose

No email, calendar, meeting, or call-recording tools. No contact enrichment. No outbound sequences. No cross-tenant queries. No `merge-records`. No endpoint returns `state`, `state_before`, or `state_after`.

## Related

- [Glossary](glossary.md), [Data model](data-model.md), [Process definition](process-definition.md), [Tenancy and authorization](tenancy-and-authorization.md), [Audit package](audit-package.md)
- ADR 0003 (the delta endpoint as change feed), ADR 0004 (single-schema pipeline), ADR 0007 (MCP SDK as an official-spec import)
