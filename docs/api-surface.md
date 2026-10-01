# API and MCP surface

One service layer, exposed as a versioned REST API and a hosted MCP endpoint. Every UI action is an API call; the product's own Agents and Automations call the same operations external clients do. The OpenAPI document is generated from code and never hand-edited.

## One registry, three outputs

Each operation is one contract in `packages/schemas/src/contracts`: `name` (kebab-case; the MCP tool name and OpenAPI `operationId`), `group`, `kind` (`read`, `write`, or `command`: the two write classes of ADR 0003, made a type), `tier`, `method` and `path`, one flat `input` schema whose path fields the path template names in braces, an `output` schema, `permissions[]`, `confirmation` template (tiers 2 to 4), `errors[]` (the refusal codes it can answer with), `phase`, and `description`. The service implements each contract with its permission scope and handler, and the registry holds the implementations. The build emits the REST router, OpenAPI 3.1, the MCP tool list with annotations, and client types, and a committed table, `@ofrecord/schemas/operations`, of each operation's method, path, path fields, kind, and permissions as plain data without zod, which the browser reads and a test holds equal to the contracts; the router binds path fields from the template and the rest from the query on GET and the JSON body otherwise. A test asserts every entry appears in all three and no route exists outside the registry, and every entry has a test against real Postgres. Operations from later phases are absent, not stubbed. For `decide` and `reconfirm` the registry carries tier 4 with a flag; the runtime confirmation resolves tier 3 for submission and acknowledgement Requirements from the Requirement's kind.

## REST conventions

- Base path `/api/v1/`. Breaking changes mean `/api/v2/` alongside.
- Authentication: session cookie, `Authorization: Bearer` API token (2), OAuth access token as a Member (2), or, on the `/email` pages only, a magic link for one Assignment; a magic link never reaches `/api`. A request with none answers 401 `not_signed_in`.
- The session cookie `ofrecord_session` is an opaque token stored as its hash in `sessions`, `HttpOnly`, `SameSite=Lax`, `Secure` on HTTPS, valid twelve hours, revoked at sign-out and unusable once the Member is removed; expired rows are purged a day later. `GET /auth/sign-in?organization=<slug>&return_to=<path>&login_hint=<name>` starts the identity provider flow (the slug falls back to `OFRECORD_ORGANIZATION`; a single tree names its one Organization there), `GET /auth/callback` completes it and sets the cookie, and `POST /auth/sign-out` revokes the session and sends the browser to the provider's sign-out page with `id_token_hint`. The values the two halves share travel in a ten-minute cookie encrypted through the KMS port. Form posts to `/api`, `/auth`, and `/email` from another origin are refused, and a body with no content type counts as a form post, so a write declares `application/json`; JSON calls cannot be made cross-site because the app grants no CORS.
- Every request is bound to one Organization by its credential. Project is a path parameter on operations over entities that are always Project-owned (Processes, Cases and everything on a Case, Form responses, Views); entities whose Project may be null (Objects, Attributes, Records, Documents, Forms, Policies, Comments) use flat paths with an optional `project_id`, and Assignments are flat. Every success carries `meta: { actor, organization_id, channel, request_id }` beside the operation's output, the JSON:API placement, so no output field is reserved.
- Every write accepts `Idempotency-Key`, unique per Actor and Organization for 24 hours; a repeat with the same body returns the original response, success or refusal, marked `Idempotent-Replayed: true`; a different body answers 422 `idempotency_mismatch`; a repeat while the first is still in flight answers 409 `in_flight`, which a client asks again; and the answer is stored in the transaction of its effect, so a request left in flight for five minutes had no effect and a repeat runs it. Reads and previews take no key.
- Request bodies are limited per surface: 4 MB on `/api` (files never pass through it; they go to storage by signed URL), 64 KB on `/auth` and on the emailed pages' decision and resend forms, and 32 MB plus 64 KB for a file attached on an emailed page. A larger body answers 413 before it is read: the error shape on `/api` and `/auth`, a page on `/email`. The origin check runs first.
- A read output names each closed set of values as an enum, so OpenAPI lists them, and a stored value outside its list fails the read as a bug rather than passing through.
- An unknown path under `/api` answers 404 `not_found` as JSON, as does a method no operation binds on a known path; it never reaches the web app. A path or body field that names a row takes a UUID, and a malformed one answers 400 `invalid` with `issues` naming the field before the operation runs; definition ids (Requirements, Stages, Milestones, Outcomes) and slugs are free strings.
- Cursor pagination: `limit`, `cursor`, `next_cursor`. The two lists a screen counts, `list-cases` and `list-assignments`, answer `total`, how many rows match their filters, on the page read without a cursor, and null on a page read by one. Every list pages on a keyset; lists order by creation unless they name other sort keys. Rows that take a client's id order by what the server records: a Comment thread by `created_at`, then the id, as the Audit package does, and Views by name, by code unit, then the id. A cursor names the list, its group, and its order, and one from another list, group, or order, or one whose instant is out of range, answers 400. A boolean in a query string is `true` or `false`; a list is the key repeated; `limit` is a number or its digits.
- Errors: `{ error: { code, message, request_id } }`; `code` is one of a closed list (`errorCodes` in `@ofrecord/schemas`, an enum in OpenAPI): `invalid`, `not_signed_in`, `forbidden`, `not_permitted`, `not_found`, `conflict`, `in_flight`, `idempotency_mismatch`, `refused`, `too_large`, `unsupported_media_type`, `request_failed`, `unavailable`, `internal`. `message` is plain language and `request_id` also travels in the `X-Request-Id` header. Fields the service adds sit beside `error`: `issues` on 400, `refusal` on 422, `current` and `changes` on 409. A body that is not JSON answers 415. Rows the caller cannot see are not-found, never forbidden. A command whose `expected_version` no longer matches returns 409 with the message "The case changed since you last saw it.", `current`, the Case as it now stands, in the shape `get-case` answers, and `changes`, the sentences of the entries recorded since that version, addressed to the caller, oldest first, at most the latest five. Refusal codes stay per operation, in each contract's `errors`. The error body and `meta` are defined in `@ofrecord/schemas` (`envelope.ts`), and OpenAPI lists for each operation only the statuses it can answer: a read never answers 409, a write answers 409 for a taken id or a request in flight and 422 for a reused `Idempotency-Key`, an operation that declares refusals answers 422 whatever its kind, one that reaches a port that can be away (a document source) answers 503, and only a command that sends `expected_version` carries `current` and `changes`.
- `DELETE` removes a row. A change that keeps the row, even one the product calls deleting, is `POST .../{verb}`: `delete-view` is a `DELETE`, and `delete-comment`, which keeps the Comment's row, is a `POST`.
- A read returns a table's row with its own columns unchanged, extended only by read-only display fields the client never writes back: names beside ids, a list row's summary, an Evidence item's standing.
- `as_of`, an ISO 8601 instant, on the reads of Attribute values, Cases, Decisions, history, and Comments: `get-case`, `get-case-history`, `list-records`, `get-records-by-ids`, `get-record-history`, `list-comments`, `list-comment-replies`, and `get-policy` (a day), and on `generate-audit-package`. A read as of an instant shows nothing recorded after it and nothing in its later state: a Case ended later reads as not ended, with the Process version in force then; an Assignment closed later as open; a Decision superseded later as not superseded; an Attribute value closed later as still active (`active_until` null); a Comment deleted later as not deleted. `get-record-history` includes the values the Record's Cases held, each with its `case_id`.
- `GET /api/v1/events/stream` is Server-Sent Events, cookie-authenticated and tenant-scoped through row-level security. Each message is `{ id, type, subject_id, project_id, case_id?, occurred_at, payload }` with no event name and the event id as the SSE id, `project_id` null for an Organization-level subject; clients invalidate and refetch. Row-level security scopes the stream by Project, as it scopes the rows the events are about: the stream reads as the session's Actor, and a stream whose session was revoked or expired ends at the next poll. A stream starts from the Organization's newest event at connect, is woken by the notification the service sends on commit, and sends a heartbeat every fifteen seconds. Events are sent in `sequence` order, which rises in commit order within an Organization, never in id order. The cursor moves past the events of Projects the Member cannot see, to the last sequence a notification announced or, on a poll, the Organization's newest, so they are never read again. Resumable from the last event id in Phase 2.
- Phase 2: bulk endpoints for Records and Cases, rate limits per Organization and tier.

### Emailed pages

An emailed link opens a page outside `/api`, server-rendered with no script. Every action is a form post and every failure is a page, never JSON. The link names one Actor and one Assignment, so the Project, the Case, and the Requirement come from the link and never from the form.

- `GET /email/{link}` shows, in order: the Organization and the recipient; the Case by its Record's display name, with its Process, number, requester, and start date; what the Requirement still needs of this person (who it waits on, addressed to them as "you", its deadline, what is missing) and, muted, why this person may act and why the Requirement applies, each the engine's sentence as `get-case` gives it; the facts; the Evidence a decision cites (`decision_evidence_ids`), grouped by the Requirement each item was bound toward, each file with its `file_text` and `version_text`; a form to add a file when the Requirement asks for documents; and the decision form (DECISIONS.md, the emailed decision page): the satisfying Outcome's button first, then the reason field, labelled "Reason" and posted as `rationale`, with the Requirement's `reasonHelp` under the label, and the other Outcomes' buttons, each posting its name as `outcome`. Opening it never uses the link. 200; 404 for an unknown link; 410 for an expired, used, or revoked one, naming its Organization, with a form to ask for a new link. A used link's page also shows its Case and the Decision it recorded, addressed to its recipient.
- `POST /email/{link}/decide` records the Decision from the form's `outcome`, `rationale`, and repeated `evidence_id` fields. The Decision cites the Evidence the page showed, which is the case's `decision_evidence_ids`. 200 when recorded, with the Case, the Decision addressed to the person ("You chose Approve on 27 September 2026."), what happens next, the reason given, and the facts; 400 when no Outcome was chosen; 403 when the Requirement needs the recipient's own sign-in, when another person is signed in on the browser, and for a post from another origin; 409 when the link was already used; 410 when it expired or was revoked; 422 when the engine refuses, with the page, the refusal, and the typed reason kept: a missing reason between the field's label and the field, any other refusal above the form.
- `POST /email/{link}/evidence` attaches a file the Requirement asks for, from a multipart form with `file`, `document_type_slug`, and an optional `name`: it goes where `add-evidence` puts an uploaded file, a new Document or a new Version of the one the type replaces, ready at once and bound toward the link's Requirement on channel `email`; the form names that Document under the type ("Any quote added becomes a new version of Desk quote."). A `name` left empty is the file's own. Attaching never uses the link, so the page comes back with the notice "Added {name}", the file in the Evidence, and the decision form. 200 when attached; 400 with no file; 403 as for a decision; 409 when the link was already used; 410 when it expired or was revoked; 413 for a file over 32 MB ("Choose a file up to 32 MB."), whether the body limit or the service refuses it; 422 when the Requirement does not ask for that type ("Quote and justification asks for no budget.") or the engine refuses. Every failure renders the page again with the reason.
- `POST /email/{link}/resend` sends the recipient a new link when the Assignment still needs them. 202 whatever the link's state, so the answer says nothing about the link.
- `GET /email/{link}/evidence/{evidence_id}` answers 302 to a fresh signed download address, or a 404 page.

When the Requirement needs sign-in, the page links to `/auth/sign-in?organization=&return_to=&login_hint=` with the recipient's Organization, the page's own path, and their address; the callback brings the person back to the same page, which then reads the session cookie. Every page, and every sign-in page that did not complete, is sent with `Cache-Control: no-store`, `Referrer-Policy: same-origin`, `X-Robots-Tag: noindex`, `X-Content-Type-Options: nosniff`, and a Content-Security-Policy that allows no script and only the page's own stylesheet by its hash, posts forms only to the app, and forbids framing; a page with the sign-out form drops the form rule, since sign-out ends at the identity provider. Decisions made here carry channel `email`.

## Safety tiers

Tiers govern MCP tool annotations and API client confirmation. The web app confirms only tier 4 and shows a preview only when its difference is non-empty. `generate-audit-package` is a write at tier 1: it records a request, changes nothing on the record, and needs no confirmation; like every write it takes `Idempotency-Key`. `run-checks` and `suggest-return-asks` (A) are writes at tier 1 for the same reason: they record Check runs and change nothing on a Case.

| Tier | Applies to | Rule |
|---|---|---|
| 1 Read | every read, every `preview` | any credential with the permission; MCP `readOnlyHint` |
| 2 Write | Records, values, Comments, Documents, Views, Forms, definitions, `start-case`, `add-evidence`, `set-fact`, `reassign`, Shares, Webhooks | client shows the server-generated confirmation text |
| 3 Non-judgement command | `decide` and `reconfirm` on submission and acknowledgement Requirements, `add-requirement`, `remove-requirement`, `reopen-requirement`, `close-case`, `reopen-case`, `migrate-case` | confirmation says what the command does, naming what it acts on; the history entry records the Member as Actor and `mcp:<client>` as channel |
| 4 Judgement | `decide` and `reconfirm` on review and approval Requirements, `waive-requirement`, `override-veto` | Member or External Participant credentials only; API tokens receive 403 before the engine; confirmation leads with the Outcome and says what it does ("Approve satisfies Approval. Waiting on Rowan Reviewer for Legal review.", "Approve ends Case 35 as approved."); Organization setting `mcp_tier4_enabled` turns it off |

A `start-case` or `decide` that carries `check_overrides` (A) is confirmed at tier 4 whatever the Requirement's kind, since submitting past a held Check is a person's act: Member or External Participant credentials only, and the confirmation names each Check and the reason given. A Decision made by a Check (A) is issued by the service, not through a client, so no confirmation applies; the engine holds it to submission and acknowledgement Requirements.

Confirmation text is generated server-side from the registry template and the command's preview: the template opens a sentence with the act ("{outcome}", "Adding {document}") and `{difference}` is the engine's `consequence`, what the act does ("satisfies Budget review.", "introduces Legal review.", "changes nothing else."), leading with what a decision does to its own Requirement and closing with whom the case then waits on. OpenAPI carries each operation's template as `x-ofrecord-confirmation`, so a tier 2 client can show it. Operations that end or remove something (`close-case`, `remove-requirement`, `archive-document`, `revoke-share`, `delete-comment`, `delete-view`, `archive-attribute`) carry `destructiveHint`.

## Operations

REST bindings follow `GET /projects/{p}/cases`, `GET .../cases/{id}`, `POST` for creates and commands as sub-resources (`POST .../cases/{id}/decide`), `PATCH` for updates. Commands name a Requirement by its `requirement_id` from the Process definition, which is unique per Case; rows on a Case carry both it and `case_requirement_id`, which events use as `subject_id`. The `events` table's `subject_id` is filled by the service from the ids the engine's event payloads name, and an Assignment event's from the row it is about. Every list returns `{ items, next_cursor }`; every Case row carries `version`, the sequence of its last history entry.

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
| `list-processes`, `get-process`, `list-process-versions`, `get-process-version` | 1 | 1 | `list-processes` with `startable` lists only the Processes a Case can start under, not archived and with a current version, by the one predicate `start-case` finds its Process with; `get-process` includes the verification summary, the current version's intake Form (`intake_form`: its id, version id, and schema, which `intake_values` answer), and the Attributes of the Process's Object that inline `values` set (`object_attributes`) |
| `list-cases` | 1 | 1 | filters by Process, active Stage, open Requirement, Milestone reached (each id at most 100 characters), assignee, overdue, final state, and start dates; Party filters are Phase 2. `q`, 1 to 100 characters, searches: a whole number matches the Case with that number, any other text the Cases whose title (the Record's display name) contains it, whatever its case; it composes with every filter and the count, and a View does not save it. `me` names the caller; an Actor matches the Assignments that name them and the open pool Assignments waiting on a Role they hold in the Case's Project, less the pools that bar them, as `list-assignments` `mine` does. `sort` is `created` (the Case number, the default) or `updated` (the last change, then the id), and `direction` is `asc` (the default) or `desc`. `group` is `none` (the default), `process` (by the Process's name, then its id), or `final_state` (active first, then each final state); the group leads the order, always ascending, so each group is whole before the next. Each row is the Case row with `title` (the Record's display name), `process_name`, and a `summary` built from the projections, never from the evaluation: the active Stages by id and name, and each Requirement someone is asked to act on with its name, deadline, whether it is overdue, the Actors it waits on, the Role a pool Assignment waits on, `waiting_on_you`, whether it waits on the caller by the one predicate `assignee_actor_id=me` and `list-assignments` `mine` use, so a pool of a Role the caller holds that does not bar them counts, and `waiting_on`, whom it waits on as the engine words it for the Case page ("waiting on you and anyone else with the Approver role"), from the Actors its open Assignments name, read once for the page. `overdue` is true when a Requirement still to be worked (open, blocked, or awaiting reconfirmation) is past its deadline, as the evaluation reads it. A grouped first page also answers `group_totals`, each group's key, name, and count in group order, null otherwise |
| `get-case` | 1 | 1 | the Case: its row, `title`, `process_name`, `facts` (each value as a person reads it, in the order the Audit package prints them), the evaluation addressed to the caller (Stages, Requirements with status, remaining, explanation, deadline sentence, why the caller may act, Outcomes and the reason field's help, Stage, and the document types each accepts, by slug and name, whether each is still missing, and the Document a file of the type would become a new Version of with the sentence that says so ("Any quote added becomes a new version of Desk quote."), the missing first (`evidence.accepts`, which the Audit package leaves out); Milestones; the blockers; the headline and the Requirements waiting on the caller; and the actions the caller may take, among them `add-evidence` for the Case and, with its `requirementId`, for each Requirement still to be worked that asks for documents, when it is asked of the caller or the caller holds `project.route`), open Assignments with their names and Role, Evidence items with their Document, Version, file and version as text, and standing (stale and why, the sentence that says so, the item that superseded it and the sentence that says so), `decision_evidence_ids`, the Evidence a decision cites, and Decisions, each with its `sentence` addressed to the caller ("You chose Approve on 27 September 2026."), naming everyone as of an instant and the decider by the name the Decision recorded, as the Audit package does, and the Policy versions it cited, by name, citation, version number, and the citation's text |
| `explain-case` | 1 | 1 | plain-language answers: what blocks completion, why each Requirement applies, why the caller may act |
| `get-case-history` | 1 | 1 | each entry with its name fields and its `sentence` ("Rowan Reviewer chose Approve on Legal review."), which calls the caller "you" and names the channel only when it is not the web; as of an instant it names everyone, as the Audit package's timeline does |
| any command with `?dry_run=true` | 1 | 1 | returns the evaluations before and after, addressed to the caller, the difference, and the confirmation text; nothing is written |
| `start-case` | 2 | 1 | a Record id or inline values, and an intake Form response id or inline intake values; inline values create the Record of the Process's Object and the response in the same transaction. A 400 names every problem in `issues` at its field (DECISIONS.md, a form's problems). A Process that is archived or has no version is not found |
| `add-evidence` | 2 | 1 | body `{ kind, document_version_id \| form_response_id \| url, requirement_id?, role? }`, or, for a file uploaded through `create-upload`, `{ kind: "document", file_id, document_type_slug, original_name, name?, requirement_id }`, which the contract refuses without its type, its `original_name`, or its `requirement_id`, or with a `role`, which follows from the type; `original_name` is the file's own, never refused for what it holds, and stored with control characters removed and cut to 255 characters, keeping its extension; `name`, trimmed, is 1 to 255 characters without tabs or line breaks: the server first checks that the Case is one the caller can see, that the caller holds `project.write`, and that the upload is the caller's, in the Case's Project, and not yet added, then reads the file back, hashes it, and extracts its text before the Case is locked, then confirms the upload, records the File, and adds a ready Version by the one rule every channel uses (docs/documents.md, Processing), a new Document named `name` or the file's own name, or a new Version of the Document already bound; 422 `type-not-needed` for a type the Requirement does not ask for ("Quote and justification asks for no budget."), which leaves the upload to send again, `unknown-requirement` for a Requirement not on the Case, and `upload-missing` for an upload that is not the caller's, not in the Case's Project, or already added; a dry run with a `file_id` is refused (400), since nothing is written to preview; returns the impact preview |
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
| `list-assignments`, `get-assignment` | 1 | 1 | mine, by Case, overdue; `sort` is `created` (the default) or `due`; mine includes the open pool Assignments whose Role the caller holds in the Case's Project, less those that bar the caller; each row names its Case's number and title, the Requirement's name and kind, the Role a pool Assignment waits on, and whether it is overdue, and says what the Requirement asks of the caller (`ask`, the engine's sentence by its kind and state and the caller's actions: "Decide on Approval."), the Case's first two facts besides its title (`facts`), when the Assignment opened (`since`, the instant a read as of an instant counts it from), and its deadline (`due_sentence`, while it is still to be worked); each Case on the page is read once, with the Organization's names read once for the page, so a page is at most 25; `get-assignment` adds what the Requirement needs and the Evidence bound toward it |
| `decide` | 3 or 4 | 1 | by Requirement kind; body: `outcome`, `rationale`, `evidence_ids`, `expected_version`, `on_behalf_of` (2); refusals return 422 with the reason. A decision cites every current Evidence item on the Case, in every channel: each item no later item supersedes, those added toward no Requirement first, then by Requirement in the definition's order, which `get-case` gives as `decision_evidence_ids`; the engine refuses a superseded or unknown item. Every command answers the Case as `get-case` returns it, read in the command's own transaction, with `history_id`, `xid` (the transaction id), and `difference`; the two ids are null when a command records nothing (a migration that changes nothing, a fact set to its current value). A 409's `current` has the same shape |
| `reconfirm` | 3 or 4 | 1 | by Requirement kind; affirms one Decision against current Evidence |
| `reassign` | 2 | 1 | where the Requirement allows, or with `assignments.manage` |
| `claim-assignment` | 2 | 2 | |
| `request-evidence` | 3 | 2 | creates a submission Requirement for a Party or External Participant |

### Checks (assisted submission)

Phase A is the assisted submission slice, which follows Phase 1 and precedes Phase 2; the registry's `phase` gains the value. Meaning, sentences, and refusals are in [Assisted submission](assisted-submission.md).

| Operation | Tier | Phase | Notes |
|---|---|---|---|
| `run-checks` | 1 | A | a write; `POST /projects/{project_id}/check-runs`; body names a Process and a Form with draft `values`, or a Case and a Requirement, or a Document Version; answers the runs with their sentences; `project.write`; 422 `checks-unavailable` where the deployment has no typed-decision adapter or its ceiling is `off`; a repeat over the same inputs answers the stored runs |
| `list-check-runs`, `get-check-run` | 1 | A | `GET /projects/{project_id}/check-runs?case_id=&requirement_id=&check_id=` and `GET /projects/{project_id}/check-runs/{check_run_id}`; `as_of`; `project.read`; the list pages by creation on a keyset cursor, like every list; each run names its Check and its Requirement beside their ids; a run without a Case is found by the Actor who asked for it only |
| `suggest-return-asks` | 1 | A | a write; `POST /projects/{project_id}/cases/{case_id}/return-asks`; body names the Requirement, the Outcome, and the reason as drafted; answers suggested asks from a closed list; the caller must be eligible to decide the Requirement |
| `get-check-accuracy` | 1 | A | `GET /projects/{project_id}/processes/{process_id}/check-accuracy?check_id=`; `as_of`; hits, misses, and false alarms per Check, Process version, and model; derived on read |
| `get-process-health` | 1 | A | `GET /projects/{project_id}/processes/{process_id}/health`; `as_of`; time per Requirement, where Cases wait, how often submissions are returned |
| `start-case`, `decide` | 2; 3 or 4 | A | gain `check_overrides[]` (`check_run_id`, `reason`); `decide` with a `returns` Outcome gains `asks[]`; refusals `check-held` and `check-stale` |
| `get-case`, `get-evidence`, `get-assignment` | 1 | A | Evidence items gain their Check results; `get-assignment` gains the Checks the Requirement carries and the asks of the Return that reopened it; the result of a sampled run is absent until the person's Decision is recorded |

No operation submits past a held Check by itself: the reason travels on the submit, so an override exists only with the submission it released.

### Evidence, Documents, Forms

| Operation | Tier | Phase |
|---|---|---|
| `list-documents`, `get-document`, `list-document-versions`, `get-document-version` (signed download URL, and `download_url_expires_at`, when it lapses) | 1 | 1 |
| `get-rendition` (`GET /document-versions/{document_version_id}/renditions/{kind}`: the Rendition's id, kind, and time, its `content` for text, and a signed `download_url` for one stored as a file, with `download_url_expires_at`; not found when the Version is not visible or has no Rendition of that kind; 400 for a kind the table does not know) | 1 | 1 |
| `create-document`, `update-document` (rename), `archive-document` | 2 | 1 |
| `create-upload` (`POST /projects/{project_id}/uploads`: reserves the upload of a file to add to a Case before any Document exists, and answers what `create-document-version` answers; an empty `content_type` is stored as `application/octet-stream`; a file that is empty or over 64 MB answers 400 with its sentence at `size_bytes` ("Choose a file up to 64 MB."), before any bytes move; a `content_type` storage cannot sign for answers 400 at `content_type`, as `create-document-version` does) | 2 | 1 |
| `create-document-version` (reserves the upload and answers a signed upload URL; an upload never confirmed is removed an hour after its URL expires), `confirm-document-version` (confirms the caller's own upload once, reads it back, records its hash, and returns the Version and its processing status; `upload-missing` for an upload that is not the caller's, not for this Document, or has no bytes yet, `upload-confirmed` for one already recorded) | 2 | 1 |
| `list-document-types`, `create-document-type` | 1 / 2 | 1 |
| `list-source-items`, `import-source-item` (creates a Version from an exact external version); 422 `source-missing` or `source-changed`, and 503 while the source is away | 1 / 2 | 1 (local adapter), 2 (Graph) |
| `list-evidence`, `get-evidence` (Evidence items, as `get-case` shows them) | 1 | 1 |
| `list-forms`, `get-form`, `create-form`, `save-form-version` | 1 / 1 / 2 / 2 | 1 |
| `submit-form` (a 400 names every problem in `issues`, as `start-case` does) | 2 | 1 |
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
| `list-templates` | 1 | 1 | each template `enable-template` can install: its slug, name, a one-line description, and the Process, Forms, Policies, Roles, and document types it installs, by name; `org.definitions.manage` |
| `enable-template` | 2 | 1 | installs a template's Process, Forms, Policies, Roles |
| `render-process-diagram` | 1 | 2 | |
| `draft-process`, `draft-form`, `draft-report`, `import-tracker` | 1 | 3 | nothing saved |
| `apply-import` | 2 | 3 | |

### Audit and reporting

| Operation | Tier | Phase |
|---|---|---|
| `generate-audit-package` (`POST /projects/{project_id}/cases/{case_id}/audit-packages`, a write answered 202; generated by a job), `get-audit-package` (`GET /projects/{project_id}/audit-packages/{audit_package_id}`; a signed `download_url` once ready, with `download_url_expires_at`), `list-audit-packages` (`GET /projects/{project_id}/audit-packages?case_id=`, oldest first, or newest first with `direction` `desc`); packages sit flat under the Project, like Assignments | 1 | 1 (package 8) |
| `list-audit-events` | 1 | 1 |
| `run-report`, `query-sql`, `list-reports`, `get-report`, `save-report`, `export-report` | 1 / 1 / 1 / 1 / 2 / 1 | 2 |
| `list-report-templates`, `get-report-template`, `create-filing`, `list-filings`, `get-filing`, `list-schedules`, `create-schedule` | | 3 |

### Collaboration

| Operation | Tier | Phase |
|---|---|---|
| `create-comment`, `list-comments`, `list-comment-replies`, `delete-comment` (own) | 2 / 1 / 1 / 2 | 1 |
| `list-views`, `get-view`, `create-view`, `update-view`, `delete-view` | 1 / 1 / 2 / 2 / 2 | 1 |
| `search-comments` | 1 | 3 |

Views are of Cases in Phase 1, under `/projects/{project_id}/views`. A View's definition is a saved `list-cases` query: its filters, sort and direction, grouping, and columns, stored with a schema version and read by it. A View is private to its owner or shared with the Project. Anyone who reads the Project keeps private Views and sees the shared ones. Sharing a View, and changing or deleting a shared one, takes `project.write` for its owner; anyone holding `project.definitions.manage` in the Project may change or delete a shared View. Anyone else who can see a View and changes it is answered 403. Each View read says whether the caller may change it (`may_change`) and share it (`may_share`), by the rule the writes enforce. `update-view` takes `expected_updated_at`, the `updated_at` the caller read; a View changed since answers 409 `conflict`, "This view changed since you opened it.", without `current`, and the client reads the View again. A View that filters by Stage, Requirement, or Milestone names its Process (`process_id`); an id the current version no longer has is kept and matches only Cases whose version still has it. `delete-view` removes the row. `create-comment` and `create-view` take an optional `id` in UUIDv7 form, minted by the client at any time; one already taken answers 409, the same in every Organization. `list-views` orders by name, by code unit, then the id.

### Automation and Agents (Phase 3)

`list-automations`, `get-automation`, `trigger-automation` (2), `list-agents`, `get-agent`, `run-agent` (2; result lands as Evidence at a Review gate), `list-runs`, `get-run`.

### Organization

| Operation | Tier | Phase |
|---|---|---|
| `whoami`, `list-members`, `list-actors`, `list-roles`, `list-projects`, `get-project` | 1 | 1 |
| `list-organizations`, `get-rollup`, `list-shares`, `create-share`, `revoke-share`, `invite-external-participant`, `send-participant-request` | 1 / 1 / 1 / 2 / 2 / 2 / 3 | 2 |

`list-actors` (`GET /actors`, optionally `ids` repeated, at most 200) names every Actor of the Organization, the System Actor included, with its kind and whether it is disabled; any Member may read it. Actor ids elsewhere stay bare, and a client names them from here.

### Events

Rows in `events`, written in the same transaction as the change. Payloads are public API shapes.

Phase 1: `case.command_applied` with the history entry as `get-case-history` returns it as of an instant, name fields and sentence included, naming everyone, for every command; derived state events when the evaluation after a command differs from before: `case.requirement_changed` (id, old and new status), `case.stage_changed`, `case.milestone_reached`, `case.milestone_lost`, `case.ended`; `assignment.created`, `assignment.reassigned` (a reassignment, or a pool that now waits on another Role, whose old row closes and new row opens), `assignment.closed` (completed, no longer needed, or cancelled), each for the rows a command or a projection repair opened and closed, `assignment.overdue`; `document_version.ready`, `document_version.failed` (`document_version_id`, `document_id`, `reason`), `document_version.stale` (one per bound Evidence item: `evidence_id`, `case_id`, `document_id`, `document_version_id`, `current_version_id`, and `reason`, `newer_version` or `source_changed`), `evidence.added`, `record.updated`, `comment.created`, `process_version.saved`, `audit_package.generated` (`audit_package_id`, `case_id`, `as_of`, `formats`, `file_id`, `file_sha256` for the ZIP, `package_hash` for `package.json`, and `manifest_hash`), `audit_package.failed` (`audit_package_id`, `case_id`, `failure_reason`).

The assisted submission slice (A) adds `check_run.completed` for a Check run that belongs to a Case (`check_run_id`, `check_id`, `case_id`, `requirement_id`, `result`), carrying the Case's Project as every event does; it joins the closed list of event types when the slice ships and is not a Phase 1 event; a run without a Case emits nothing, and a Decision made by a Check emits `case.command_applied` and the derived events as any command does. Phase 2 adds Share, webhook, delegation, claim, and External Participant events; Phase 3 adds Run and Filing events. Delivery: the SSE stream in Phase 1; webhooks in Phase 2, webhooks signed per subscription, retried with backoff, and surfaced as an Assignment to the webhook owner when delivery gives up.

## MCP

OAuth 2.1 as the user with PKCE; client allowlist per Organization; no API keys. Tool annotations from the registry. Responses are human-readable text with a structured JSON block. The endpoint holds no mailbox, calendar, or contact scopes and has no cross-tenant tool.

## Excluded

Email, calendar, meeting, or call-recording tools; contact enrichment; outbound sequences; cross-tenant queries; `merge-records`.
