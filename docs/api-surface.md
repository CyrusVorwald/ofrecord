# API and MCP surface

One service layer, exposed as a versioned REST API and a hosted MCP endpoint. Every UI action is an API call; the product's own Agents and Automations call the same operations external clients do. The OpenAPI document is generated from code and never hand-edited.

## One registry, three outputs

Each operation is one registry entry: `name` (kebab-case; the MCP tool name and OpenAPI `operationId`), `group`, `kind` (`read`, `write`, or `command`: the two write classes of ADR 0003, made a type), `tier`, `method` and `path`, one flat `input` schema whose path fields the path template names in braces, an `output` schema, `permissions[]`, `confirmation` template (tiers 2 to 4), `errors[]` (the refusal codes it can answer with), `phase`, `description`, and in the service a handler. The build emits the REST router, OpenAPI 3.1, the MCP tool list with annotations, and client types; the router binds path fields from the template and the rest from the query on GET and the JSON body otherwise. A test asserts every entry appears in all three and no route exists outside the registry, and every entry has a test against real Postgres. Operations from later phases are absent, not stubbed. For `decide` and `reconfirm` the registry carries tier 4 with a flag; the runtime confirmation resolves tier 3 for submission and acknowledgement Requirements from the Requirement's kind.

## REST conventions

- Base path `/api/v1/`. Breaking changes mean `/api/v2/` alongside.
- Authentication: session cookie, `Authorization: Bearer` API token (2), OAuth access token as a Member (2), or, on the `/email` pages only, a magic link for one Assignment; a magic link never reaches `/api`. A request with none answers 401 `not_signed_in`.
- The session cookie `ofrecord_session` is an opaque token stored as its hash in `sessions`, `HttpOnly`, `SameSite=Lax`, `Secure` on HTTPS, valid twelve hours, revoked at sign-out and unusable once the Member is removed; expired rows are purged a day later. `GET /auth/sign-in?organization=<slug>&return_to=<path>&login_hint=<name>` starts the identity provider flow (the slug falls back to `OFRECORD_ORGANIZATION`; a single tree names its one Organization there), `GET /auth/callback` completes it and sets the cookie, and `POST /auth/sign-out` revokes the session and sends the browser to the provider's sign-out page with `id_token_hint`. The values the two halves share travel in a ten-minute cookie encrypted through the KMS port. Form posts to `/api`, `/auth`, and `/email` from another origin are refused, and a body with no content type counts as a form post, so a write declares `application/json`; JSON calls cannot be made cross-site because the app grants no CORS.
- Every request is bound to one Organization by its credential. Project is a path parameter on operations over entities that are always Project-owned (Processes, Cases and everything on a Case, Form responses); entities whose Project may be null (Objects, Attributes, Records, Documents, Forms, Policies, Comments) use flat paths with an optional `project_id`, and Assignments are flat. Every success carries `meta: { actor, organization_id, channel, request_id }` beside the operation's output, the JSON:API placement, so no output field is reserved.
- Every write accepts `Idempotency-Key`, unique per Actor and Organization for 24 hours; a repeat with the same body returns the original response, success or refusal, marked `Idempotent-Replayed: true`; a different body answers 422; a repeat while the first is still in flight answers 409. Reads and previews take no key.
- Request bodies are limited per surface: 4 MB on `/api` (files never pass through it; they go to storage by signed URL), 64 KB on `/auth` and on the emailed pages' decision and resend forms, and 32 MB plus 64 KB for a file attached on an emailed page. A larger body answers 413 before it is read: the error shape on `/api` and `/auth`, a page on `/email`. The origin check runs first.
- A read output names each closed set of values as an enum, so OpenAPI lists them, and a stored value outside its list fails the read as a bug rather than passing through.
- Cursor pagination: `limit`, `cursor`, `next_cursor`. A boolean in a query string is `true` or `false`; a list is the key repeated.
- Errors: `{ error: { code, message, request_id } }`; `message` is plain language and `request_id` also travels in the `X-Request-Id` header. Fields the service adds sit beside `error`: `issues` on 400, `refusal` on 422, `current` on 409. A body that is not JSON answers 415. Rows the caller cannot see are not-found, never forbidden. A command whose `expected_version` no longer matches returns 409 with `current`, the Case as it now stands.
- `as_of`, an ISO 8601 instant, on the reads of Attribute values, Cases, Decisions, history, and Comments: `get-case`, `get-case-history`, `list-records`, `get-records-by-ids`, `get-record-history`, `list-comments`, `list-comment-replies`, and `get-policy` (a day), and on `generate-audit-package`. A read as of an instant shows nothing recorded after it and nothing in its later state: a Case ended later reads as not ended, with the Process version in force then; an Assignment closed later as open; a Decision superseded later as not superseded; an Attribute value closed later as still active (`active_until` null); a Comment deleted later as not deleted. `get-record-history` includes the values the Record's Cases held, each with its `case_id`.
- `GET /api/v1/events/stream` is Server-Sent Events, cookie-authenticated and tenant-scoped through row-level security. Each message is `{ id, type, subject_id, case_id?, occurred_at, payload }` with no event name and the event id as the SSE id; clients invalidate and refetch. A stream starts from the newest event at connect, is woken by the notification the service sends on commit, and sends a heartbeat every fifteen seconds. Resumable from the last event id in Phase 2.
- Phase 2: bulk endpoints for Records and Cases, rate limits per Organization and tier.

### Emailed pages

An emailed link opens a page outside `/api`, server-rendered with no script. Every action is a form post and every failure is a page, never JSON. The link names one Actor and one Assignment, so the Project, the Case, and the Requirement come from the link and never from the form.

- `GET /email/{link}` shows the Case summary, what the Requirement still needs and why this person may act, the Evidence, a form to attach a file when the Requirement asks for documents, and one form per Outcome; opening it never uses the link. 200; 404 for an unknown link; 410 for an expired, used, or revoked one, with a form to ask for a new link.
- `POST /email/{link}/decide` records the Decision from the form's `outcome`, `rationale`, and repeated `evidence_id` fields. The Decision cites every current Evidence item the page showed. 200 when recorded; 400 when no Outcome was chosen; 403 when the Requirement needs the recipient's own sign-in, when another person is signed in on the browser, and for a post from another origin; 409 when the link was already used; 410 when it expired or was revoked; 422 when the engine refuses, with the page, the reason, and the typed rationale kept.
- `POST /email/{link}/evidence` attaches a file the Requirement asks for, from a multipart form with `file`, `document_type_slug`, and an optional `name`: it becomes a Document whose Version is ready at once, bound toward the link's Requirement in the role of the matching document entry, on channel `email`. Attaching never uses the link, so the page comes back with the notice "Attached {name}.", the file in the Evidence, and the Outcome forms. 200 when attached; 400 with no file; 403 as for a decision; 409 when the link was already used; 410 when it expired or was revoked; 413 for a file over 32 MB, whether the body limit or the service refuses it; 422 when the Requirement does not ask for that type ("This request does not need a budget.") or the engine refuses. Every failure renders the page again with the reason.
- `POST /email/{link}/resend` sends the recipient a new link when the Assignment still needs them. 202 whatever the link's state, so the answer says nothing about the link.
- `GET /email/{link}/evidence/{evidence_id}` answers 302 to a fresh signed download address, or a 404 page.

When the Requirement needs sign-in, the page links to `/auth/sign-in?organization=&return_to=&login_hint=` with the recipient's Organization, the page's own path, and their address; the callback brings the person back to the same page, which then reads the session cookie. Every page, and every sign-in page that did not complete, is sent with `Cache-Control: no-store`, `Referrer-Policy: same-origin`, `X-Robots-Tag: noindex`, `X-Content-Type-Options: nosniff`, and a Content-Security-Policy that allows no script, posts forms only to the app, and forbids framing; a page with the sign-out form drops the form rule, since sign-out ends at the identity provider. Decisions made here carry channel `email`.

## Safety tiers

Tiers govern MCP tool annotations and API client confirmation. The web app confirms only tier 4 and shows a preview only when its difference is non-empty. `generate-audit-package` is a write at tier 1: it records a request, changes nothing on the record, and needs no confirmation; like every write it takes `Idempotency-Key`.

| Tier | Applies to | Rule |
|---|---|---|
| 1 Read | every read, every `preview` | any credential with the permission; MCP `readOnlyHint` |
| 2 Write | Records, values, Comments, Documents, Views, Forms, definitions, `start-case`, `add-evidence`, `set-fact`, `reassign`, Shares, Webhooks | client shows the server-generated confirmation text |
| 3 Non-judgement command | `decide` and `reconfirm` on submission and acknowledgement Requirements, `add-requirement`, `remove-requirement`, `reopen-requirement`, `close-case`, `reopen-case`, `migrate-case` | confirmation names the Case and the Requirement; the history entry records the Member as Actor and `mcp:<client>` as channel |
| 4 Judgement | `decide` and `reconfirm` on review and approval Requirements, `waive-requirement`, `override-veto` | Member or External Participant credentials only; API tokens receive 403 before the engine; confirmation names the Case, the Requirement, and the Outcome; Organization setting `mcp_tier4_enabled` turns it off |

Confirmation text is generated server-side from the registry template and the command's preview. Operations that end or remove something (`close-case`, `remove-requirement`, `archive-document`, `revoke-share`, `delete-comment`, `delete-view`, `archive-attribute`) carry `destructiveHint`.

## Operations

REST bindings follow `GET /projects/{p}/cases`, `GET .../cases/{id}`, `POST` for creates and commands as sub-resources (`POST .../cases/{id}/decide`), `PATCH` for updates. Commands name a Requirement by its `requirement_id` from the Process definition, which is unique per Case; rows on a Case carry both it and `case_requirement_id`, which events use as `subject_id`. The `events` table's `subject_id` is filled by the service from the ids the engine's event payloads name. Every list returns `{ items, next_cursor }`; every Case row carries `version`, the sequence of its last history entry.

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
| `list-cases` | 1 | 1 | by Process, active Stage, open Requirement, Milestone reached, assignee, overdue, Party, final state, dates; each row carries a `summary` (active Stages, Requirements someone is asked to act on, who is waiting, overdue) built from the projections, never from the evaluation |
| `get-case` | 1 | 1 | the evaluation: Stages, Requirements with status and remaining, Milestones, open Assignments, Evidence, Decisions |
| `explain-case` | 1 | 1 | plain-language answers: what blocks completion, why each Requirement applies, why the caller may act |
| `get-case-history` | 1 | 1 | |
| any command with `?dry_run=true` | 1 | 1 | returns the evaluation difference and the confirmation text; nothing is written |
| `start-case` | 2 | 1 | a Record id or inline values, and an intake Form response id or inline intake values; inline values create the Record of the Process's Object and the response in the same transaction |
| `add-evidence` | 2 | 1 | body `{ kind, document_version_id \| form_response_id \| url, requirement_id?, role? }`; returns the impact preview |
| `set-fact` | 2 | 1 | returns the impact preview |
| `add-requirement`, `remove-requirement`, `reopen-requirement`, `close-case` | 3 | 1 | `project.route`; reason required |
| `waive-requirement` | 4 | 1 | `project.waive`; reason required |
| `migrate-case` | 3 | 1 | `project.route`; preview first |
| `override-veto` | 4 | 2 | `project.override`; reason required |
| `reopen-case` | 3 | 2 | `project.route`; reason required |
| `delegate`, `revoke-delegation` | 2 | 2 | |

### Assignments and Decisions

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `list-assignments`, `get-assignment` | 1 | 1 | mine, by Case, overdue; what the Requirement needs and what is bound |
| `decide` | 3 or 4 | 1 | by Requirement kind; body: `outcome`, `rationale`, `evidence_ids`, `expected_version`, `on_behalf_of` (2); refusals return 422 with the reason; the response carries the canonical Case, `history_id`, and the transaction id, both null when a command records nothing (a migration that changes nothing, a fact set to its current value) |
| `reconfirm` | 3 or 4 | 1 | by Requirement kind; affirms one Decision against current Evidence |
| `reassign` | 2 | 1 | where the Requirement allows, or with `assignments.manage` |
| `claim-assignment` | 2 | 2 | |
| `request-evidence` | 3 | 2 | creates a submission Requirement for a Party or External Participant |

### Evidence, Documents, Forms

| Operation | Tier | Phase |
|---|---|---|
| `list-documents`, `get-document`, `list-document-versions`, `get-document-version` (signed download URL) | 1 | 1 |
| `get-rendition` (`GET /document-versions/{document_version_id}/renditions/{kind}`: the Rendition's id, kind, and time, its `content` for text, and a signed `download_url` for one stored as a file; not found when the Version is not visible or has no Rendition of that kind; 400 for a kind the table does not know) | 1 | 1 |
| `create-document`, `update-document` (rename), `archive-document` | 2 | 1 |
| `create-document-version` (reserves the upload and answers a signed upload URL; an upload never confirmed is removed an hour after its URL expires), `confirm-document-version` (confirms the caller's own upload once, reads it back, records its hash, and returns the Version and its processing status; `upload-missing` for an upload that is not the caller's, not for this Document, or has no bytes yet, `upload-confirmed` for one already recorded) | 2 | 1 |
| `list-document-types`, `create-document-type` | 1 / 2 | 1 |
| `list-source-items`, `import-source-item` (creates a Version from an exact external version) | 1 / 2 | 1 (local adapter), 2 (Graph) |
| `list-evidence`, `get-evidence` | 1 | 1 |
| `list-forms`, `get-form`, `create-form`, `save-form-version` | 1 / 1 / 2 / 2 | 1 |
| `submit-form` | 2 | 1 |
| `get-form-response` | 1 | 1 |

### Policies and knowledge

| Operation | Tier | Phase |
|---|---|---|
| `list-policies`, `get-policy` (with version; `as_of`), `create-policy`, `save-policy-version` | 1 / 1 / 2 / 2 | 1 |
| `search-policies`, `explain-requirement`, `ask-knowledge-base` | 1 | 3 |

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
| `generate-audit-package` (`POST /projects/{project_id}/cases/{case_id}/audit-packages`, a write answered 202; generated by a job), `get-audit-package` (`GET /projects/{project_id}/audit-packages/{audit_package_id}`), `list-audit-packages` (`GET /projects/{project_id}/audit-packages?case_id=`, oldest first); packages sit flat under the Project, like Assignments | 1 | 1 (package 8) |
| `list-audit-events` | 1 | 1 |
| `run-report`, `query-sql`, `list-reports`, `get-report`, `save-report`, `export-report` | 1 / 1 / 1 / 1 / 2 / 1 | 2 |
| `list-report-templates`, `get-report-template`, `create-filing`, `list-filings`, `get-filing`, `list-schedules`, `create-schedule` | | 3 |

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

### Events

Rows in `events`, written in the same transaction as the change. Payloads are public API shapes.

Phase 1: `case.command_applied` with the history entry as `get-case-history` returns it, name fields included, for every command; derived state events when the evaluation after a command differs from before: `case.requirement_changed` (id, old and new status), `case.stage_changed`, `case.milestone_reached`, `case.milestone_lost`, `case.ended`; `assignment.created`, `assignment.reassigned`, `assignment.closed` (completed, no longer needed, or cancelled), `assignment.overdue`; `document_version.ready`, `document_version.failed` (`document_version_id`, `document_id`, `reason`), `document_version.stale` (one per bound Evidence item: `evidence_id`, `case_id`, `document_id`, `document_version_id`, `current_version_id`, and `reason`, `newer_version` or `source_changed`), `evidence.added`, `record.updated`, `comment.created`, `process_version.saved`, `audit_package.generated` (`audit_package_id`, `case_id`, `as_of`, `formats`, `file_id`, `file_sha256` for the ZIP, `package_hash` for `package.json`, and `manifest_hash`).

Phase 2 adds Share, webhook, delegation, claim, and External Participant events; Phase 3 adds Run and Filing events. Delivery: the SSE stream in Phase 1; webhooks in Phase 2, webhooks signed per subscription, retried with backoff, and surfaced as an Assignment to the webhook owner when delivery gives up.

## MCP

OAuth 2.1 as the user with PKCE; client allowlist per Organization; no API keys. Tool annotations from the registry. Responses are human-readable text with a structured JSON block. The endpoint holds no mailbox, calendar, or contact scopes and has no cross-tenant tool.

## Excluded

Email, calendar, meeting, or call-recording tools; contact enrichment; outbound sequences; cross-tenant queries; `merge-records`.
