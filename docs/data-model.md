# Data model

**Purpose.** The entities the product stores, their key fields, who owns them, and the rules that make two of them (Attribute values and the firing log) the sources of truth for data history and process history (ADR 0001). Drizzle schema definitions are written from this document; where they disagree, this document is corrected first. Terms are defined in the [glossary](glossary.md).

## Conventions

- **Identifiers.** Every row has an `id` that is a UUIDv7 (time-ordered, so audit exports sort stably by id within a timestamp). Public identifiers shown to users are the same UUIDs; there is no second "friendly id" column except `cases.number`, a per-Project sequence for display.
- **Timestamps.** `timestamptz`, UTC, microsecond precision. Every table has `created_at` and `created_by_actor_id`. Tables that are mutable have `updated_at`. Tables that are append-only do not.
- **Tenancy columns.** Every row carries `organization_id`. Rows owned by a Project also carry `project_id`. Both are non-null on Project-scoped tables; `project_id` is absent on Organization-scoped tables. Row-level security predicates are specified in [Tenancy and authorization](tenancy-and-authorization.md).
- **Archive, not delete.** User-visible entities carry `archived_at`. Nothing user-visible is hard-deleted except a Comment by its own author, which is a soft delete (`deleted_at`) that preserves the row for audit. Attribute values and firing-log rows are never deleted by any role.
- **Version tables.** Processes, Forms, and Policies are each a header row plus an immutable version table. The header holds identity and current pointers; versions hold content. A version row is never updated after insert.
- **JSON columns.** Used only where the shape is user-defined (Process definition, Form schema, View layout, Share scope) or where the row is an immutable snapshot (firing log). Every JSON column has a zod schema in code; the schema version is stored alongside.

## Entity catalog

Owner level is where the entity lives per the brief (section 2a): **Org** means Organization-owned and shared into Projects; **Project** means Project-owned. **Temporal** means the entity's values are stored as closed-interval history rather than overwritten.

### Tenancy and actors

| Entity | Purpose | Key fields | Tenancy | Owner | Temporal |
|---|---|---|---|---|---|
| `organizations` | The tenant | `name`, `slug`, `settings` (jsonb: tier-4-over-MCP enabled, branding), `archived_at` | self | — | no |
| `organization_edges` | Tree links | `parent_organization_id`, `child_organization_id`, `kind` (`ownership` \| `monitoring`), `created_by_actor_id`, `revoked_at` | parent org | — | no |
| `projects` | Container and authorization boundary | `organization_id`, `name`, `slug`, `settings`, `archived_at` | org | Org | no |
| `actors` | Every writer | `organization_id`, `kind` (`member` \| `external_participant` \| `agent` \| `automation` \| `api_token` \| `system`), `display_name`, `disabled_at` | org | Org | no |
| `members` | Licensed users | `actor_id`, `organization_id`, `email`, `idp_subject`, `idp_issuer`, `status` | org | Org | no |
| `external_participants` | Non-member actors | `actor_id`, `organization_id`, `email`, `party_record_id` (nullable), `display_name` | org | Org | no |
| `api_tokens` | Integration credentials | `actor_id`, `organization_id`, `token_hash`, `scopes[]`, `expires_at`, `last_used_at`, `revoked_at` | org | Org | no |
| `agents`, `automations` | Non-human actors | `actor_id`, `project_id`, definition fields (Phase 3; reserved) | org+project | Project | no |
| `roles` | Permission bundles | `organization_id`, `name`, `permissions[]`, `is_builtin` | org | Org | no |
| `role_grants` | Role assigned to a Member, at Org or Project scope | `member_id`, `role_id`, `organization_id`, `project_id` (nullable = org-wide), `granted_by_actor_id`, `revoked_at` | org (+project) | Org or Project | no |
| `project_memberships` | Which Members can see a Project at all | `project_id`, `member_id`, `added_by_actor_id`, `removed_at` | org+project | Project | no |

One `system` Actor exists per Organization and is created with it. Every Actor row belongs to exactly one Organization; a person with Membership in two Organizations is two Members and two Actors.

### Objects, Records, Attributes

| Entity | Purpose | Key fields | Tenancy | Owner | Temporal |
|---|---|---|---|---|---|
| `objects` | User-defined types | `organization_id`, `project_id` (nullable = org-level), `name`, `plural_name`, `slug`, `is_builtin`, `archived_at` | org (+project) | either | no |
| `attributes` | Typed fields on an Object or Process | `organization_id`, `project_id` (nullable), `owner_kind` (`object` \| `process`), `object_id` or `process_id`, `name`, `slug`, `type`, `is_required`, `is_unique`, `is_multi_value`, `default_value` (jsonb), `config` (jsonb: select options, currency code, referenced object), `archived_at` | org (+project) | follows owner | no |
| `records` | Instances of Objects | `organization_id`, `project_id`, `object_id`, `archived_at` | org+project | Project | no (values are) |
| `attribute_values` | Every value ever set | see below | org+project | Project | **yes** |
| `record_links` | Duplicate linking (never merge) | `record_id`, `linked_record_id`, `kind` (`duplicate_of`), `created_by_actor_id` | org+project | Project | no |

**Party** is a row in `objects` with `is_builtin = true` and `slug = 'party'`, created with each Organization at Org level. Its built-in Attributes: `name` (text, required), `kind` (select: person \| organization), `email` (email, multi-value), `phone` (phone, multi-value), `address` (location), `external_id` (text). Users may add Attributes to Party; they may not archive the built-in ones.

Org-level Objects and Attributes are visible to every Project unless the Project restricts them via `project_object_restrictions` (`project_id`, `object_id`, `hidden`). Records of an Org-level Object still carry a `project_id`: they belong to the Project that created them.

### Attribute values (temporal)

```
attribute_values
  id                   uuid
  organization_id      uuid   not null
  project_id           uuid   not null
  attribute_id         uuid   not null
  record_id            uuid   nullable   -- exactly one of record_id / case_id is set
  case_id              uuid   nullable   -- Process-scoped Attributes live on the Case
  value                jsonb  not null   -- typed per attributes.type; see type catalog
  ordinal              int    not null default 0   -- multi-value ordering
  active_from          timestamptz not null
  active_until         timestamptz nullable   -- null = current
  created_by_actor_id  uuid   not null
  channel              text   not null   -- web | email | portal | api | mcp:<client> | system | import
  firing_id            uuid   nullable   -- set when a Step completion wrote this value
```

Rules:

1. **Close, then insert.** Setting a value inserts a new row with `active_from = now()` and sets `active_until = now()` on the row it supersedes, in one transaction. The same instant is used for both.
2. **Never update contents.** The application role may `UPDATE` only `active_until`, and only from `NULL` to a value. This is a grant, not a convention.
3. **Current value predicate:** `active_until IS NULL`. A partial index on `(attribute_id, record_id) WHERE active_until IS NULL` and its `case_id` twin are load-bearing (ADR 0001).
4. **`as_of` predicate:** `active_from <= :t AND (active_until IS NULL OR active_until > :t)`.
5. **Clearing a value** closes the current row and inserts nothing. Absence at time t means no open row at t.
6. **Multi-value Attributes** hold one row per element; replacing the set closes all open rows and inserts the new set with ordinals.
7. **Import** writes historic rows with `active_from`/`active_until` taken from the source data and `channel = 'import'`, so `as_of` works from day one.
8. **Uniqueness** (`is_unique`) is enforced over current values only, via a unique partial index on `(attribute_id, value) WHERE active_until IS NULL` for scalar types.

### Attribute type catalog

| Type | `value` shape | Validation and notes |
|---|---|---|
| `text` | string | max 64 KB; searchable |
| `number` | number | double; `config.precision` optional |
| `currency` | `{ amount: string, currency: "USD" }` | amount as decimal string to avoid float; currency code from `config` |
| `date` | `"YYYY-MM-DD"` | calendar date, no zone |
| `timestamp` | ISO 8601 with offset | stored as given, compared in UTC |
| `checkbox` | boolean | |
| `select` | `{ option_id }` | options in `config.options[]` with `id`, `label`, `archived`; labels editable, ids stable |
| `multi_select` | `{ option_id }` per row | multi-value by definition |
| `rating` | integer | `config.max` (default 5) |
| `email` | string | RFC 5322 syntax check only |
| `phone` | `{ e164: string, raw: string }` | |
| `location` | `{ line1, line2, city, region, postal_code, country, lat?, lng? }` | |
| `record_reference` | `{ record_id }` | `config.object_id` constrains the target Object; cross-Project references allowed only within one Organization |
| `actor_reference` | `{ actor_id }` | `config.actor_kinds[]` optional filter |
| `file` | `{ file_id }` | multi-value allowed |

### Processes and Cases

| Entity | Purpose | Key fields | Tenancy | Owner | Temporal |
|---|---|---|---|---|---|
| `processes` | Header | `organization_id`, `project_id`, `name`, `slug`, `current_version_id`, `archived_at` | org+project | Project | no |
| `process_versions` | Immutable definitions | `process_id`, `version_number`, `definition` (jsonb, see [Process definition](process-definition.md)), `definition_schema_version`, `verification_report` (jsonb), `has_blocking_findings` (always false for saved rows), `migration_map` (jsonb, nullable), `source` (jsonb: `{ kind: manual \| draft \| import \| template, text?, file_id? }`), `saved_by_actor_id`, `created_at` | org+project | Project | no (immutable) |
| `cases` | A Record in a Process | `organization_id`, `project_id`, `process_id`, `process_version_id`, `record_id`, `number`, `state` (jsonb, internal: current position; never exposed), `final_state` (`approved` \| `rejected` \| `closed` \| null), `started_by_actor_id`, `started_at`, `ended_at`, `mailbox_address` (Phase 2) | org+project | Project | no |
| `case_stages` | Derived current Stages, for queries and Views | `case_id`, `stage_id` (Step id from definition), `entered_at` | org+project | Project | no (rebuilt from firings) |
| `assignments` | To-do items | `organization_id`, `project_id`, `case_id`, `step_id`, `activation_id` (distinguishes repeat visits to a Step in a loop), `assignee_actor_id` (nullable while unassigned), `eligible_rule` (jsonb snapshot), `due_at`, `escalated_at`, `status` (`open` \| `completed` \| `cancelled` \| `reassigned`), `completed_firing_id`, `created_by_actor_id`, `reassigned_from_assignment_id` | org+project | Project | no |
| `case_migrations` | Convenience index over migration firings | `case_id`, `from_version_id`, `to_version_id`, `firing_id` | org+project | Project | no |

`cases.state` is the engine's stored position. It is a JSON column read and written only by the engine adapter; it never appears in API responses. Users see `case_stages`, which the service layer rewrites after every firing from the firing's recorded result.

### Forms, Files, Evidence, Policies

| Entity | Purpose | Key fields | Tenancy | Owner | Temporal |
|---|---|---|---|---|---|
| `forms` | Header | `organization_id`, `project_id` (nullable), `name`, `slug`, `current_version_id`, `archived_at` | org (+project) | either | no |
| `form_versions` | Immutable schemas | `form_id`, `version_number`, `schema` (jsonb), `schema_version`, `source`, `saved_by_actor_id` | org (+project) | follows header | no |
| `form_responses` | Submitted input | `organization_id`, `project_id`, `form_version_id`, `case_id` (nullable), `record_id` (nullable), `values` (jsonb), `submitted_by_actor_id`, `channel`, `submitted_at` | org+project | Project | no (immutable) |
| `files` | Uploaded content | `organization_id`, `project_id`, `storage_key`, `sha256`, `size_bytes`, `content_type`, `original_name`, `uploaded_by_actor_id`, `channel`, `scan_status`, `archived_at` | org+project | Project | no |
| `evidence` | File or Form response bound to a Step completion | `organization_id`, `project_id`, `case_id`, `step_id`, `activation_id`, `kind` (`file` \| `form_response`), `file_id` or `form_response_id`, `attached_by_actor_id`, `channel`, `attached_at`, `firing_id` (set when the Step completes; null while pending) | org+project | Project | no (immutable) |
| `policies` | Header | `organization_id`, `project_id` (nullable), `name`, `citation` (e.g. "2 CFR 200.332"), `current_version_id`, `archived_at` | org (+project) | either | no |
| `policy_versions` | Immutable texts | `policy_id`, `version_number`, `text`, `effective_from`, `effective_until` (nullable), `source_url`, `saved_by_actor_id` | org (+project) | follows header | no |

Evidence attaches to a Step **activation** on a Case before the Step completes; when the completion fires, every pending Evidence row for that activation gets `firing_id` set. Evidence is never re-bound. Files are content-addressed by `sha256`; the same content uploaded twice is two `files` rows sharing a `storage_key`.

Policy versions carry `effective_from`/`effective_until` so a report run `as_of` a past date can name the version in force then. This is the one place where "which version applies" is a date question rather than a pointer.

### The firing log and Decisions

```
firing_log                       -- append-only; process history truth (ADR 0001)
  id                     uuid
  organization_id        uuid  not null
  project_id             uuid  not null
  case_id                uuid  not null
  process_version_id     uuid  not null
  sequence               bigint not null    -- per-case monotonic, 1..n
  kind                   text  not null     -- start | step_completed | escalated | migrated | cancelled | compensated
  step_id                text  nullable     -- definition Step id
  activation_id          uuid  nullable
  outcome                text  nullable     -- Outcome name for step_completed
  actor_id               uuid  not null
  channel                text  not null
  on_behalf_of_actor_id  uuid  nullable     -- reserved; never used for decision steps
  state_before           jsonb not null     -- internal
  state_after            jsonb not null     -- internal
  stages_after           text[] not null    -- Step ids now active; the user-facing part of state
  evidence_ids           uuid[] not null default '{}'
  policy_version_ids     uuid[] not null default '{}'
  form_response_ids      uuid[] not null default '{}'
  run_id                 uuid  nullable     -- Phase 3
  compensates_firing_id  uuid  nullable     -- for kind = compensated
  note                   text  nullable
  occurred_at            timestamptz not null
  idempotency_key        text  nullable  unique per organization
```

```
decisions                        -- denormalized, immutable projection of decision-step firings
  id, organization_id, project_id, case_id, firing_id (unique), step_id, step_name_snapshot,
  outcome, actor_id, actor_display_name_snapshot, channel, evidence_ids, policy_version_ids,
  occurred_at
```

Rules:

1. Every engine firing is one `firing_log` row, written in the same transaction as the state change, Assignment updates, and Evidence binding. If the transaction fails, nothing is recorded.
2. `sequence` is assigned under a per-Case lock and has a unique constraint on `(case_id, sequence)`; the log for one Case is a total order.
3. `decisions` rows are inserted only for `kind = step_completed` on Steps whose kind is `decision`. The snapshots (`step_name_snapshot`, `actor_display_name_snapshot`) exist so an Audit package renders correctly even if a Step is later renamed in a new version or a Member leaves.
4. **Compensation, not undo.** A mistaken Decision is answered by a `compensated` firing that names the original and moves the Case per a compensation rule in the definition (ADR 0003). The original row is untouched.
5. `state_before` and `state_after` are internal and are never returned by the API. `stages_after` is what `get-case-history` shows.

### Collaboration and access

| Entity | Purpose | Key fields | Tenancy | Owner | Temporal |
|---|---|---|---|---|---|
| `comments` | Threaded remarks | `organization_id`, `project_id`, `case_id` or `record_id`, `parent_comment_id`, `body`, `author_actor_id`, `channel`, `deleted_at` | org+project | Project | no |
| `shares` | Cross-Organization or external access to one Case | `organization_id` (owner), `project_id`, `case_id`, `recipient_kind` (`organization` \| `external_participant`), `recipient_organization_id` or `recipient_actor_id`, `scope` (jsonb: `visible_step_ids[]`, `actable_step_ids[]`, `visible_attribute_ids[]`, `evidence: all \| visible_steps \| none`, `comments: all \| none`), `granted_by_actor_id`, `granted_at`, `revoked_by_actor_id`, `revoked_at` | owner org+project | Project | no |
| `webhooks` | Event subscriptions | `organization_id`, `project_id` (nullable), `url`, `secret_hash`, `event_types[]`, `disabled_at` | org (+project) | either | no |
| `webhook_deliveries` | Delivery attempts | `webhook_id`, `event_id`, `attempt`, `status_code`, `delivered_at`, `next_retry_at` | org | — | no |
| `views` | Saved filters and layouts | `organization_id`, `project_id`, `target` (`cases` \| `records`), `process_id` or `object_id`, `definition` (jsonb), `owner_actor_id`, `is_shared` | org+project | Project | no |
| `magic_links` | One-action or one-session tokens | `organization_id`, `token_hash`, `actor_id`, `purpose` (`complete_assignment` \| `portal_session`), `assignment_id` (nullable), `expires_at`, `used_at`, `revoked_at` | org | — | no |
| `audit_events` | Application audit log (not the firing log) | `organization_id`, `project_id` (nullable), `kind`, `actor_id`, `channel`, `subject_kind`, `subject_id`, `detail` (jsonb), `occurred_at` | org | — | append-only |

`audit_events` records what the firing log does not: sign-ins, Share grants and revocations, Role changes, exports, API token use, and rejected guard evaluations. It has the same grant profile as the firing log. See [Security](security.md).

### Events and jobs

| Entity | Purpose | Key fields |
|---|---|---|
| `events` | Outbox for webhooks and the SSE stream | `id`, `organization_id`, `project_id`, `type`, `subject_id`, `payload` (jsonb), `cursor` (bigint, per-organization monotonic), `occurred_at` |
| `jobs` | Postgres job queue (ADR 0004) | `id`, `organization_id`, `kind`, `payload`, `run_at`, `locked_at`, `locked_by`, `attempts`, `last_error`, `completed_at` |

The per-Organization `cursor` on `events` is the sync cursor from ADR 0003. Events are derived from firings and Attribute-value writes in the same transaction; they are a delivery mechanism, not a third source of truth, and can be regenerated from the two truth stores.

### Reserved for later phases

Named here so Phase 1 does not paint them into a corner; not otherwise specified.

| Entity | Phase | Note |
|---|---|---|
| `runs`, `run_steps` | 3 | One Run per Automation or Agent execution; prompts and outputs verbatim |
| `reports`, `report_templates`, `report_template_versions` | 2–3 | Reports over tenant-scoped views |
| `submissions`, `schedules` | 3 | A Submission is a Case in a Process; the table holds the delivery side |
| `documents`, `document_chunks` | 3 | Knowledge base; pgvector embeddings |
| `case_mailboxes`, `inbound_messages` | 2 | Inbound email |

## Grants for the application role

The application connects as `ofrecord_app`. Migrations run as a separate owner role. `REVOKE ALL` first, then:

| Table | SELECT | INSERT | UPDATE | DELETE |
|---|---|---|---|---|
| `firing_log`, `decisions`, `audit_events`, `form_responses`, `evidence`, `webhook_deliveries` | yes | yes | no | no |
| `attribute_values` | yes | yes | `active_until` column only | no |
| `process_versions`, `form_versions`, `policy_versions` | yes | yes | no | no |
| `events` | yes | yes | no | no |
| `comments` | yes | yes | `deleted_at`, `body` (until first reply or 15 minutes, enforced in service) | no |
| `jobs` | yes | yes | yes | yes (completed rows only, by policy) |
| everything else | yes | yes | yes | no |

Every column-level restriction here is a test in the schema test suite: the suite connects as `ofrecord_app` and asserts that each forbidden statement fails.

## Derived and denormalized data

Three tables are projections and are rebuilt, never authored: `case_stages` (from the latest firing's `stages_after`), `decisions` (from decision-step firings), and `events` (from firings and value writes). A rebuild job exists for each and is run in tests to prove the projection matches its source.

## Related

- [Glossary](glossary.md), [Process definition](process-definition.md), [Tenancy and authorization](tenancy-and-authorization.md), [Audit package](audit-package.md), [Security](security.md)
- ADR 0001 (two sources of truth), ADR 0003 (write classes, sync cursor), ADR 0004 (Postgres backbone)
