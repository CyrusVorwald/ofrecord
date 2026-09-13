# API and MCP surface

One service layer, exposed as a versioned REST API and a hosted MCP endpoint. Every UI action is an API call; the product's own Agents and Automations call the same operations external clients do. The OpenAPI document is generated from code and never hand-edited.

## One registry, three outputs

Each operation is one registry entry: `name` (kebab-case; the MCP tool name and OpenAPI `operationId`), `group`, `tier`, `method` and `path`, `input` and `output` zod schemas, `permissions[]`, `confirmation` template (tiers 2–4), `phase`, `description`. The build emits the REST router, OpenAPI 3.1, the MCP tool list with annotations, and client types. A test asserts every entry appears in all three and no route exists outside the registry. Operations from later phases are absent, not stubbed.

## REST conventions

- Base path `/api/v1/`. Breaking changes mean `/api/v2/` alongside.
- Authentication: session cookie, `Authorization: Bearer` API token, OAuth access token as a Member, or a magic link for one Assignment.
- Every request is bound to one Organization by its credential. Project is a path parameter on Project-scoped operations. Every response carries `actor`, `organization_id`, `channel`.
- Every write accepts `Idempotency-Key`; a repeat with the same body returns the original response, with a different body 422.
- Cursor pagination: `limit`, `cursor`, `next_cursor`.
- Errors: `{ error: { code, message, request_id } }`; `message` is plain language. Rows the caller cannot see are not-found, never forbidden.
- `as_of` on every read of Attribute values, Cases, Decisions, and history.
- `GET /api/v1/events/stream` is Server-Sent Events, resumable from the last event id.
- Phase 2: bulk endpoints for Records and Cases, rate limits per Organization and tier.

## Safety tiers

| Tier | Applies to | Rule |
|---|---|---|
| 1 Read | every read | any credential with the permission; MCP `readOnlyHint` |
| 2 Data write | Records, values, Comments, Files, Views, Forms, definitions, `start-case`, `migrate-case`, `cancel-case`, Shares, Webhooks | client shows the server-generated confirmation text |
| 3 Non-decision completion | `complete-assignment` on intake and task Steps, `attach-evidence`, `submit-form` on a Step, `reassign-assignment` | confirmation; the firing records the Member as Actor and `mcp:<client>` as channel |
| 4 Decision completion | `complete-assignment` on a decision Step | Member or External Participant credentials only; API tokens receive 403 before the engine; confirmation names the Case, the Step, and the Outcome; Organization setting `mcp_tier4_enabled` turns it off |

Confirmation text is generated server-side from the registry template. Operations that end or remove something (`cancel-case`, `revoke-share`, `delete-comment`, `delete-view`, `archive-attribute`) carry `destructiveHint`.

## Operations

REST bindings follow `GET /projects/{p}/cases`, `GET .../cases/{id}`, `POST` for creates and actions (`POST .../assignments/{id}:complete`), `PATCH` for updates.

### Data

| Operation | Tier | Phase |
|---|---|---|
| `list-objects`, `list-attribute-definitions` | 1 | 1 |
| `list-records`, `get-records-by-ids`, `get-record-history` | 1 | 1 |
| `create-record`, `update-record` | 2 | 1 |
| `create-object`, `update-object`, `create-attribute`, `update-attribute`, `archive-attribute` | 2 | 1 |
| `search-records`, `upsert-record`, `link-duplicate` | 1 / 2 / 2 | 2 |

### Processes and Cases

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `list-processes`, `get-process`, `list-process-versions`, `get-process-version` | 1 | 1 | `get-process` includes the verification summary |
| `list-cases` | 1 | 1 | by Process, Stage, assignee, overdue, Party, final state, dates |
| `get-case` | 1 | 1 | Stages, `waiting_on`, open Assignments, Evidence, Decisions |
| `get-case-history` | 1 | 1 | |
| `start-case` | 2 | 1 | Record id or inline values; optional intake Form response |
| `migrate-case`, `cancel-case` | 2 | 1 | `project.assignments.manage` |
| `compensate-decision` | 4 | 2 | |

### Assignments

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `list-assignments`, `get-assignment` | 1 | 1 | mine, team, by Case, overdue; the Step's requirements and what is attached |
| `complete-assignment` | 3 or 4 | 1 | by Step kind; body: `outcome`, `evidence_ids`, `note`; rule failures return 422 with the reason |
| `reassign-assignment` | 3 | 1 | where the Step allows, or with `assignments.manage` |
| `request-evidence` | 3 | 2 | creates a task Assignment for a Party or External Participant |

### Evidence, Files, Forms

| Operation | Tier | Phase |
|---|---|---|
| `attach-evidence`, `list-evidence`, `get-evidence` | 3 / 1 / 1 | 1 |
| `upload-file` (signed URL then confirm), `get-file` | 2 / 1 | 1 |
| `list-forms`, `get-form`, `create-form`, `save-form-version` | 1 / 1 / 2 / 2 | 1 |
| `submit-form` | 2, or 3 on a Step | 1 |
| `get-form-response` | 1 | 1 |

### Policies and knowledge

| Operation | Tier | Phase |
|---|---|---|
| `list-policies`, `get-policy` (with version; `as_of`), `create-policy`, `save-policy-version` | 1 / 1 / 2 / 2 | 1 |
| `search-policies`, `explain-step`, `ask-knowledge-base` | 1 | 3 |

### Process authoring

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `check-process` | 1 | 1 | definition in, report out |
| `create-process`, `save-process-version` | 2 | 1 | save refuses on blocking findings; records `source` |
| `enable-template` | 2 | 1 | installs a template's Process, Forms, Policies, Roles |
| `render-process-diagram` | 1 | 2 | |
| `draft-process`, `draft-form`, `draft-report`, `import-tracker` | 1 | 3 | nothing saved |
| `apply-import` | 2 | 3 | |

### Audit and reporting

| Operation | Tier | Phase |
|---|---|---|
| `generate-audit-package` (job), `get-audit-package` | 1 | 1 |
| `list-audit-events` | 1 | 1 |
| `run-report`, `query-sql`, `list-reports`, `get-report`, `save-report`, `export-report` | 1 / 1 / 1 / 1 / 2 / 1 | 2 |
| `list-report-templates`, `get-report-template`, `create-submission`, `list-submissions`, `get-submission`, `list-schedules`, `create-schedule` | | 3 |

### Collaboration

| Operation | Tier | Phase |
|---|---|---|
| `create-comment`, `list-comments`, `list-comment-replies`, `delete-comment` (own) | 2 / 1 / 1 / 2 | 1 |
| `search-comments` | 1 | 3 |

### Automation and Agents (Phase 3)

`list-automations`, `get-automation`, `trigger-automation` (2), `list-agents`, `get-agent`, `run-agent` (2; result lands as Evidence at a Review gate), `list-runs`, `get-run`.

### Organization

| Operation | Tier | Phase |
|---|---|---|
| `whoami`, `list-members`, `list-roles`, `list-projects`, `get-project` | 1 | 1 |
| `list-organizations`, `get-rollup`, `list-shares`, `create-share`, `revoke-share`, `invite-external-participant`, `send-participant-request` | 1 / 1 / 1 / 2 / 2 / 2 / 3 | 2 |

### Events and configuration

| Operation | Tier | Phase |
|---|---|---|
| `list-event-types`, SSE stream (REST only) | 1 | 1 |
| `list-views`, `save-view`, `delete-view` | 1 / 2 / 2 | 1 |
| `subscribe`, `unsubscribe`, `list-webhooks` | 2 / 2 / 1 | 2 |
| `get-changes` (delta from a cursor) | 1 | 3 |

## Events

Rows in `events`, written in the same transaction as the change. Payloads are public API shapes.

Phase 1: `case.started`, `case.step_completed` (history entry), `case.migrated`, `case.cancelled`, `case.ended`, `assignment.created`, `assignment.reassigned`, `assignment.cancelled`, `assignment.completed`, `assignment.overdue`, `evidence.attached`, `record.updated` (Record id, changed Attribute ids), `comment.created`, `process_version.saved`, `audit_package.generated`.

Phase 2 adds Share, webhook, and External Participant events; Phase 3 adds Run and Submission events. Delivery: SSE in Phase 1; webhooks in Phase 2, signed per subscription, retried with backoff, and surfaced as an Assignment to the webhook owner when delivery gives up.

## MCP

OAuth 2.1 as the user with PKCE; client allowlist per Organization; no API keys. Tool annotations from the registry. Responses are human-readable text with a structured JSON block. The endpoint holds no mailbox, calendar, or contact scopes and has no cross-tenant tool.

## Excluded

Email, calendar, meeting, or call-recording tools; contact enrichment; outbound sequences; cross-tenant queries; `merge-records`; any endpoint returning internal position.
