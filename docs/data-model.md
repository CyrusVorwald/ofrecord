# Data model

Entities, key fields, ownership, and the rules that make Attribute values and the case history the two sources of truth: value history for data, the case history for process. Drizzle schema definitions are written from this document.

## Conventions

- **Ids** are UUIDv7. `cases.number` is a per-Project display sequence; nothing else has a friendly id.
- **Timestamps** are `timestamptz` in UTC. Every table has `created_at` and `created_by_actor_id`. Append-only tables have no `updated_at`.
- **Tenancy.** Every row carries `organization_id`. Project-owned rows also carry `project_id`. Predicates are in [Tenancy and authorization](tenancy-and-authorization.md).
- **Archive, not delete.** User-visible entities carry `archived_at`. The only soft delete is a Comment by its author (`deleted_at`, row preserved). Attribute values and case-history rows are never deleted by any role.
- **Version tables.** Processes, Forms, Policies, and Documents are a header row plus an immutable version table.
- **JSON columns** hold only user-defined shapes (definitions, Form schemas, View layouts, Share scopes) and immutable snapshots. Each has a zod schema and a stored schema version.
- **Phase.** Tables marked 2 or 3 are named so Phase 1 migrations do not block them; no code is written for them in Phase 1.

## Tenancy and actors

| Table | Key fields | Scope | Phase |
|---|---|---|---|
| `organizations` | `name`, `slug`, `settings` (jsonb), `archived_at` | self | 1 |
| `organization_edges` | `parent_organization_id`, `child_organization_id`, `kind` (`ownership` \| `monitoring`), `accepted_at`, `revoked_at` | parent | 2 |
| `projects` | `organization_id`, `name`, `slug`, `archived_at` | org | 1 |
| `actors` | `organization_id`, `kind` (`member` \| `external_participant` \| `agent` \| `automation` \| `api_token` \| `system`), `display_name`, `disabled_at` | org | 1 |
| `members` | `actor_id`, `email`, `idp_issuer`, `idp_subject`, `status` | org | 1 |
| `external_participants` | `actor_id`, `email`, `party_record_id`, `display_name` | org | 2 |
| `api_tokens` | `actor_id`, `token_hash`, `permissions[]`, `project_ids[]`, `expires_at`, `revoked_at` | org | 2 |
| `roles` | `organization_id`, `name`, `permissions[]`, `is_builtin` | org | 1 |
| `role_grants` | `member_id`, `role_id`, `project_id` (null = Organization-wide), `revoked_at` | org (+project) | 1 |

One `system` Actor exists per Organization. A person in two Organizations is two Members and two Actors.

## Objects, Records, Attribute values

| Table | Key fields | Scope | Phase |
|---|---|---|---|
| `objects` | `project_id` (null = Organization-level), `name`, `plural_name`, `slug`, `is_builtin`, `archived_at` | org (+project) | 1 |
| `attributes` | `owner_kind` (`object` \| `process`), `object_id` or `process_id`, `name`, `slug`, `type`, `is_required`, `is_unique`, `is_multi_value`, `default_value`, `config` (jsonb), `archived_at` | follows owner | 1 |
| `records` | `object_id`, `project_id` (null for Records of Organization-level Objects), `archived_at` | org (+project) | 1 |
| `attribute_values` | below | follows record or case | 1 |

**Party** is a built-in Organization-level Object (`slug = 'party'`) with Attributes `name`, `kind` (person \| organization), `email` (multi-value), `phone` (multi-value), `address`, `external_id`. Users may add Attributes to it and may not archive the built-in ones.

### Attribute values

```
attribute_values
  id, organization_id, project_id (nullable)
  attribute_id
  record_id | case_id          -- exactly one set; Process-scoped Attributes live on the Case
  value            jsonb       -- shape per type, below
  ordinal          int         -- multi-value ordering
  active_from      timestamptz
  active_until     timestamptz -- null = current
  created_by_actor_id, channel
  history_id        uuid        -- set when a command wrote the value
```

1. Setting a value inserts a row with `active_from = now()` and sets `active_until = now()` on the row it supersedes, in one transaction, at the same instant.
2. The application role may `UPDATE` only `active_until`, only from `NULL`, and a trigger requires `active_until >= active_from`. Value contents are never updated.
3. Current value: `active_until IS NULL`. Partial indexes on `(attribute_id, record_id)` and `(attribute_id, case_id)` where `active_until IS NULL`.
4. `as_of t`: `active_from <= t AND (active_until IS NULL OR active_until > t)`.
5. Clearing closes the current row and inserts nothing.
6. Multi-value Attributes hold one row per element; replacing the set closes all open rows.
7. Import writes rows with historic intervals and `channel = 'import'`. Back-dated writes are possible only through import and are marked as such.
8. Uniqueness is enforced over current values by a unique partial index.

### Attribute types

| Type | `value` | Notes |
|---|---|---|
| `text` | string | searchable |
| `number` | number | `config.precision` |
| `currency` | `{ amount: string, currency }` | decimal string |
| `date` | `YYYY-MM-DD` | |
| `timestamp` | ISO 8601 with offset | |
| `checkbox` | boolean | |
| `select`, `multi_select` | `{ option_id }` | options in `config.options[]`; ids stable, labels editable |
| `rating` | integer | `config.max` |
| `email`, `phone` | string / `{ e164, raw }` | |
| `location` | `{ line1, line2, city, region, postal_code, country, lat?, lng? }` | |
| `record_reference` | `{ record_id }` | `config.object_id` constrains the target; same Organization only |
| `actor_reference` | `{ actor_id }` | |
| `document` | `{ document_id }` | the current Version is shown; Decisions cite Versions, not Attributes |

## Processes and Cases

| Table | Key fields | Phase |
|---|---|---|
| `processes` | `project_id`, `name`, `slug`, `current_version_id`, `archived_at` | 1 |
| `process_versions` | `process_id`, `version_number`, `definition` (jsonb), `definition_schema_version`, `verification_report` (jsonb), `source` (jsonb: kind, text, file_id), `saved_by_actor_id` | 1 |
| `cases` | `project_id`, `process_id`, `process_version_id`, `record_id`, `intake_form_response_id`, `number`, `final_state`, `started_at`, `ended_at` | 1 |
| `case_requirements` | `case_id`, `requirement_id` (definition id, or a generated id for a Condition), `kind`, `enforcement`, `status` (`not_applicable` \| `open` \| `satisfied` \| `waived` \| `vetoed` \| `withdrawn`), `origin` (`definition` \| `added` \| `condition`), `spec` (jsonb, for added Requirements and Conditions), `created_by_history_id`, `opened_at`, `due_at`, `paused_at`, `remaining_on_pause`, `closed_by_history_id` | 1 |
| `case_milestones` | `case_id`, `milestone_id`, `reached_at`, `reached_by_history_id`, `lost_at`, `lost_by_history_id`; one row per reach | 1 |
| `assignments` | `case_requirement_id`, `assignee_actor_id` (null = any eligible Actor), `office_party_id` (nullable), `claimed_by_actor_id`, `due_at`, `status` (`open` \| `completed` \| `no_longer_needed` \| `cancelled`), `completed_history_id` | 1 |
| `member_offices` | `member_id`, `party_record_id` | 2 |
| `delegations` | `from_actor_id`, `to_actor_id`, `project_id`, `requirement_kinds[]`, `starts_at`, `ends_at`, `revoked_at` | 2 |

`case_requirements` is the durable state of each obligation on a Case. `blocked` and `needs_reconfirmation` are derived by evaluation, not stored; Stage state is derived from Milestones. Assignments are a projection of the evaluation: one per Case Requirement per designated Actor or office, or one with a null assignee under an `any` rule and a Role policy.

## Evidence: Documents, Forms, Policies

| Table | Key fields | Phase |
|---|---|---|
| `document_types` | `slug`, `name`, `content_types[]`, `archived_at` | 1 |
| `documents` | `project_id` (null = Organization-level), `document_type_slug`, `name`, `current_version_id` (moves only when a Version is `ready`), `archived_at` | 1 |
| `document_versions` | `document_id`, `version_number`, `file_id`, `status` (`received` \| `processed` \| `ready` \| `failed`; forward-only), `failure_reason`, `channel`, `note` | 1 |
| `renditions` | `document_version_id`, `kind` (`text` in Phase 1; `pdf`, `thumbnail`, `accessible`, `embedding`, `summary` in Phase 3), `file_id` or `content`, `run_id` (Phase 3) | 1 |
| `files` | `storage_key`, `sha256`, `size_bytes`, `content_type`, `original_name`, `channel` | 1 |
| `forms` | `project_id` (nullable), `name`, `slug`, `current_version_id`, `archived_at` | 1 |
| `form_versions` | `form_id`, `version_number`, `schema` (jsonb), `saved_by_actor_id` | 1 |
| `form_responses` | `form_version_id`, `values` (jsonb), `submitted_by_actor_id`, `channel`, `submitted_at` | 1 |
| `evidence` | `case_id`, `case_requirement_id` (nullable), `kind` (`document` \| `form_response` \| `fact` \| `reference`), `document_version_id` or `form_response_id` or `attribute_value_id` or `url`, `role`, `supersedes_evidence_id`, `channel`, `history_id` | 1 |
| `policies` | `project_id` (nullable), `name`, `slug`, `citation`, `current_version_id`, `archived_at` | 1 |
| `policy_versions` | `policy_id`, `version_number`, `text`, `effective_from`, `effective_until`, `source_url`, `saved_by_actor_id` | 1 |

Evidence is anything a Decision cites, bound to a Case and optionally to a Requirement in a named role: a Document Version, a Form response, a fact (one `attribute_values` row, so the exact value judged is pinned), or an external reference. A newer item for the same Document, Form, or Attribute bound toward the same Requirement and role supersedes the earlier row; Decisions cite the rows they judged, which stay readable. Version and Rendition contents are never updated; only a Version's intake status moves, forward. Files are deduplicated by `sha256` within an Organization only. Policy versions carry effective dates so a read `as_of` a past date names the version in force then.

## History and Decisions

```
case_history                    -- append-only; one row per command applied
  id, organization_id, project_id, case_id, process_version_id
  sequence          bigint    -- per-Case, 1..n, unique with case_id
  command           text      -- start | decide | reconfirm | add_evidence | set_fact | add_requirement
                              -- | remove_requirement | waive | override | reassign | reopen | close
                              -- | reopen_case | migrate
  case_requirement_id, decision_id
  actor_id, authority, on_behalf_of_actor_id, channel
  reason            text      -- required for waive, override, remove_requirement, reopen, close, reopen_case
  enforcement       text      -- of the Requirement, on waive, override, remove_requirement
  open_requirements_before text[], open_requirements_after text[]
  milestones_after  text[]
  evidence_ids uuid[], policy_version_ids uuid[]
  run_id            uuid      -- Phase 3
  occurred_at, idempotency_key
```

```
decisions                     -- immutable
  id, organization_id, project_id, case_id, case_requirement_id, history_id
  requirement_name_snapshot, outcome, effect
  actor_id, actor_display_name_snapshot, authority, on_behalf_of_actor_id, office_party_id, channel
  rationale, evidence_ids, policy_version_ids, condition_requirement_id, due_at_snapshot
  superseded_by_history_id     -- set when a return, reopen, or later decision supersedes it
  occurred_at
```

1. A command is written in the same transaction as its state changes. The transaction locks the `cases` row (`FOR UPDATE`) and assigns `sequence = last + 1`.
2. Refused commands are not history. They are written to `audit_events` after the refused transaction rolls back.
3. Every `decide` and `reconfirm` produces a `decisions` row. Snapshots let the Audit package render after a Requirement is renamed, a deadline changes, or a Member leaves.
4. `superseded_by_history_id` is the only column set after insert, and only from null; it records that a later command displaced the Decision. The Decision's content never changes.

## Collaboration and access

| Table | Key fields | Phase |
|---|---|---|
| `comments` | `case_id` or `record_id`, `parent_comment_id`, `body`, `author_actor_id`, `channel`, `deleted_at` | 1 |
| `views` | `project_id`, `target` (`cases` \| `records`), `process_id` or `object_id`, `definition` (jsonb), `owner_actor_id`, `is_shared` | 1 |
| `magic_links` | `token_hash`, `actor_id`, `assignment_id`, `expires_at`, `used_at`, `revoked_at` | 1 |
| `audit_events` | `kind`, `actor_id`, `channel`, `subject_kind`, `subject_id`, `detail` (jsonb), `occurred_at` | 1 |
| `events` | `type`, `subject_id`, `payload` (jsonb), `occurred_at` | 1 |
| `jobs` | `kind`, `payload`, `run_at`, `locked_at`, `attempts`, `last_error`, `completed_at` | 1 |
| `shares` | `case_id`, `recipient_kind`, `recipient_organization_id` or `recipient_actor_id`, `scope` (jsonb), `granted_by_actor_id`, `revoked_at` | 2 |
| `share_requirements`, `share_attributes` | `share_id`, `requirement_id`, `actable` / `share_id`, `attribute_id`; written with the Share for RLS joins | 2 |
| `webhooks`, `webhook_deliveries` | | 2 |
| `runs`, `reports`, `report_templates`, `submissions`, `packages`, `schedules`, `case_mailboxes` | | 3 |

`audit_events` records what the case history does not: sign-ins, magic-link use, Role changes, rejected completions, exports. It has the same grants as the case history. `events` is a delivery outbox for the SSE stream and, later, webhooks; it is not a source of truth and is not consulted for audit.

## Grants for the application role

The application connects as `ofrecord_app`. Migrations run as the owner role.

| Table | SELECT | INSERT | UPDATE | DELETE |
|---|---|---|---|---|
| `case_history`, `audit_events`, `evidence`, `form_responses`, `renditions`, `files`, `events`, `*_versions` | yes | yes | no | no |
| `document_versions` | yes | yes | `status`, `failure_reason`, forward only, by trigger | no |
| `decisions` | yes | yes | `superseded_by_history_id`, from null only | no |
| `attribute_values` | yes | yes | `active_until` only | no |
| `comments` | yes | yes | `deleted_at` only | no |
| `jobs` | yes | yes | yes | completed rows |
| everything else | yes | yes | yes | no |

The schema test suite connects as `ofrecord_app` and asserts each forbidden statement fails.

## Projections

`case_requirements.status`, `case_milestones`, `assignments`, and the `cases` columns `final_state` and `ended_at` are derived from the history and Decisions. A rebuild job exists for each and runs in tests to prove the projection matches its source.
