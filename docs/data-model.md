# Data model

Entities, key fields, ownership, and the rules that make Attribute values and the case history the two sources of truth: value history for data, the case history for process. Drizzle schema definitions are written from this document.

## Conventions

- **Ids** are UUIDv7. `cases.number` is a per-Project display sequence; nothing else has a friendly id.
- **Timestamps** are `timestamptz` in UTC. Every table has `created_at` and `created_by_actor_id`. Append-only tables have no `updated_at`.
- **Tenancy.** Every row carries `organization_id`. Project-owned rows also carry `project_id`. Predicates are in [Tenancy and authorization](tenancy-and-authorization.md).
- **Archive, not delete.** User-visible entities carry `archived_at`. The only soft delete is a Comment, by its author or by whoever manages its Project (`deleted_at` and `deleted_by_actor_id`, set once together, row preserved). Attribute values and case-history rows are never deleted by any role. Views are preferences, deleted by their owner.
- **Version tables.** Processes, Forms, Policies, and Documents are a header row plus an immutable version table.
- **JSON columns** hold only user-defined shapes (definitions, Form schemas, View layouts, Share scopes) and immutable snapshots. Each has a zod schema; each user-defined shape carries a stored schema version. Immutable snapshots the product writes (`case_history.detail`, a Process version's report, sentences, and changes) carry no version until their shape first changes incompatibly; an absent version reads as 1, and that change freezes the old schema and upcasts it in the one function that reads the column. A Requirement snapshot inside a detail is such a shape. A committed sample of each, with the purchase request's definition and intake Form and a View's definition, is read by today's read schemas in `packages/schemas/src/stored-shapes.test.ts`, so such a change fails there first. A rule added for what a person sends goes on an input schema beside the read schema (`NewProcessDefinition` beside `ProcessDefinition`), never on the schema that reads stored rows, so a row saved before the rule still reads.
- **Phase.** Tables marked 2 or 3 are named so Phase 1 migrations do not block them; no code is written for them in Phase 1. Tables, columns, and values marked A belong to the assisted submission slice, which follows Phase 1 ([Assisted submission](assisted-submission.md)); its migration adds them, and widens the value list of `actors.kind` by `check`.
- **Denormalized scope.** Version tables, Renditions, Attributes, and every row that belongs to a Case, Record, or Process carries the `organization_id` and `project_id` of its owner, so every row-level policy is a local predicate. A pending upload carries its Document's scope, and an Audit package its Case's. A trigger refuses a row whose scope differs from its owner's, and an owner the session cannot see counts as not found. `sessions` is an Organization-scoped credential and carries no Project.
- **References.** Every reference between rows is a composite key on `(organization_id, id)`, so a row can never name another Organization's Actor, Record, File, or history entry; foreign-key checks bypass row-level security, and a single-column key would accept an invisible parent. `updated_at` is maintained by trigger; on `records` it exists only for the row lock, since a Record's changes are its values' history, and the API does not return it.
- **Constraints.** Value lists are `CHECK` constraints on `text` columns, not Postgres enums, so a new value is a constraint change rather than an `ALTER TYPE`, and are complete from the start, Phase 2 values included; a list is data, not behavior. `authority` and `channel` are free text: the engine alone writes authority from the list in packages/schemas, which the slice widens by `check` (A), and a channel can name an MCP client, be `check` (A) on a Check's Decision, or be `fac` (2) on an Attribute value the single audit watch set from the FAC ([Public records plan](public-records-plan.md)). `case_history.idempotency_key` is unique per Actor and Organization. A Case is ended exactly when it has a final state; a Version has a failure reason exactly when it failed.

## Tenancy and actors

| Table | Key fields | Scope | Phase |
|---|---|---|---|
| `organizations` | `name`, `slug`, `system_actor_id` | self | 1 |
| `organization_settings` | `organization_id` (unique), `checks_ceiling` (`off` \| `advise` \| `require` \| `decide`; no row, or a null `checks_ceiling`, means the shape's default), `profile_ceiling_seen` (the lower of the profile's ceiling and the adapter's that the Organization was last told of, recorded when it is created and then by its System Actor; no row, or null, counts as the current one), and the working calendar, set together or not at all: `calendar_time_zone` (an IANA zone), `calendar_working_days` (days of the week, 0 Sunday to 6 Saturday), and `calendar_holidays` (`us_federal` \| `us_federal_dc` \| `none`); none means UTC, every day a working day, no holidays ([Process definition](process-definition.md), Deadlines); `calendar_closed_days` (dates, sorted and once each, empty by default: the Organization's own closed days besides the holidays, wave 4); and the default reminders, set together or not at all: `reminder_first_after_days`, `reminder_every_days`, `reminder_warn_before_days`, and `reminder_max`; none means the deployment's, first after 1 business day, every 2, a warning 1 before the deadline, at most 5 (Reminders) | org | A |
| `organization_edges` | `parent_organization_id`, `child_organization_id`, `kind` (`ownership` \| `monitoring`), `accepted_at`, `revoked_at` | parent | 2 |
| `projects` | `organization_id`, `name`, `slug`, `next_case_number`, `archived_at` | org | 1 |
| `project_audit_watches` | `project_id` (unique), `process_id`, `starts_cases` (the System starts a subrecipient's next Audit year when its fiscal year ends; false) | project | 2 |
| `actors` | `organization_id`, `kind` (`member` \| `external_participant` \| `agent` \| `automation` \| `api_token` \| `system`; `check` is A; `app`, one per Installation, is 2), `display_name`, `disabled_at` (an External Participant's, and an App Actor's when its App is uninstalled) | org | 1 |
| `members` | `actor_id`, `email`, `idp_issuer`, `idp_subject`, `status` (`invited` \| `active` \| `removed`), `time_zone` (the IANA zone the Member's browser reported or they chose, by which their daily summary comes at 08:00; null until known, read as UTC; 2) | org | 1 |
| `external_participants` | `actor_id` (unique), `email` (unique per Organization without regard to case), `party_record_id` (a Record of the built-in Party Object, a trigger refusing any other and any Actor not of kind `external_participant`); the display name is on `actors`, as a Member's is; inserted once and never changed but for `email`, which `send-notice-again` corrects after a failed notice (wave 5, audited `external_participant.address_corrected`); disabling sets `actors.disabled_at` | org | 2 |
| `api_tokens` | `actor_id`, `token_hash`, `permissions[]`, `project_ids[]`, `expires_at`, `revoked_at` | org | 2 |
| `roles` | `organization_id`, `name`, `permissions[]`, `is_builtin` | org | 1 |
| `role_grants` | `member_id`, `role_id`, `organization_id` (the Organization granted in; the Member's own, or an owned descendant), `project_id` (null = Organization-wide), `revoked_at` (set once; a later grant is a new row) | org (+project) | 1 |
| `actor_grants` | `actor_id` (the Check Actor, or an App Actor (2), a trigger refusing any other kind), `permission`, `organization_id`, `project_id`, `revoked_at` | org + project | A |

One `system` Actor exists per Organization, and one `check` Actor (A), created with the first Process version that sets a Check to `decide`. Each Installation has one `app` Actor (2), named as the App is; its Installation's permissions are its actor grants in the Projects chosen, which `visible_project_ids()` and `permitted_project_ids()` read while it is enabled. A person in two Organizations is two Members and two Actors.

## Objects, Records, Attribute values

| Table | Key fields | Scope | Phase |
|---|---|---|---|
| `objects` | `project_id` (null = Organization-level), `name`, `plural_name`, `slug`, `is_builtin`, `archived_at` | org (+project) | 1 |
| `attributes` | `owner_kind` (`object` \| `process`), `object_id` or `process_id`, `name`, `slug`, `type`, `is_required`, `is_unique`, `is_multi_value`, `is_builtin`, `default_value`, `config` (jsonb), `archived_at` | follows owner | 1 |
| `records` | `object_id`, `project_id` (null for Records of Organization-level Objects), `archived_at` | org (+project) | 1 |
| `attribute_values` | below | follows record or case | 1 |

`archived_at` on objects, records, processes, forms, policies, and document types is reserved: Phase 1 has no operation that archives them, so it is always null, and the grant to set it arrives with that operation.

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
  enforced_unique   boolean     -- copied from the Attribute by trigger on insert
  reference_record_id uuid      -- generated and stored: value->>'record_id'
```

1. Setting a value inserts a row with `active_from = now()` and sets `active_until = now()` on the row it supersedes, in one transaction, at the same instant.
2. The application role may `UPDATE` only `active_until`, only from `NULL`, and a trigger requires `active_until >= active_from`. Value contents are never updated.
3. Current value: `active_until IS NULL`. Partial indexes on `(attribute_id, record_id)` and `(attribute_id, case_id)` where `active_until IS NULL`. A stored generated `reference_record_id`, the `record_id` of a reference value as a `uuid`, and a partial index on it over current values serve a Party's Cases under row-level security ([API surface](api-surface.md), `list-cases` `party_record_id`), since a plain `uuid` comparison is leakproof where `->>` is not.
4. `as_of t`: `active_from <= t AND (active_until IS NULL OR active_until > t)`.
5. Clearing closes the current row and inserts nothing. Blank text is no value: a value or an element of only spaces is never stored, so it clears as null does and takes no unique slot.
6. Multi-value Attributes hold one row per element; replacing the set closes all open rows.
7. Import writes rows with historic intervals and `channel = 'import'`. Back-dated writes are possible only through import and are marked as such.
8. Uniqueness is enforced over current values by a unique partial index on `(attribute_id, value)` over rows with `enforced_unique` set. Turning uniqueness on for an Attribute flags its current values in the same statement and fails while duplicates exist, with 409 at `is_unique` ("Records already share a Vendor code, so it cannot be unique."). A unique Attribute's value is at most 500 characters, so its index holds it in any script.

### Attribute types

| Type | `value` | Notes |
|---|---|---|
| `text` | string, at most 10,000 characters | searchable |
| `number` | number | `config.precision` |
| `currency` | `{ amount: string, currency }` | decimal string, not negative, zero allowed, of at most 15 digits and no more decimal places than the currency's minor unit in ISO 4217, stored as typed less grouping commas and leading zeros and shown with the currency's decimals ("1250.5" in USD is "1,250.50 USD"); the minor units are a table in `packages/schemas`, tested against the published list (DECISIONS.md, an amount); `currency` is three capital letters |
| `date` | `YYYY-MM-DD` | |
| `timestamp` | ISO 8601 with offset | |
| `checkbox` | boolean | |
| `select`, `multi_select` | `{ option_id }` | options in `config.options[]`; ids stable, labels editable |
| `rating` | integer | `config.max` |
| `email`, `phone` | string / `{ e164, raw }` | |
| `location` | `{ line1, line2, city, region, postal_code, country, lat?, lng? }` | |
| `record_reference` | `{ record_id }` | `config.object_id` constrains the target; same Organization only |
| `actor_reference` | `{ actor_id }` | |
| `document` | `{ document_id }` (2) | |

An Attribute's `type` and `is_multi_value` are fixed when it is made, and it keeps the order it was made in, which the display-name rule reads. A `multi_select` always holds several values and a `select`, `checkbox`, or `location` one, so `is_multi_value` is set for the first and refused for the others. Its `config` is checked by its type when it is made or changed, each problem at its key: a choice's `options` are at least one, each with a label and an id, no id twice, an empty label at `config.options.<i>.label`; a currency's `currency` is required, three capital letters; a rating's `max`, when set, is a whole number from 1 to 10; a record reference's `object_id` names an Object of the Attribute's Organization and of its Project or none, and each of its values names a Record of that Object the caller can see; one they cannot see answers as a missing one does ("Parent must be a record."), so a reference reveals nothing. A Template's seed reference names its Object by slug instead, resolved when the Template is installed to the Project's Object with that slug, else the Organization's; a slug no Object has refuses the install with 422 ("No object has the slug party."). What stored values depend on is fixed: `object_id` and `currency` are set when the Attribute is made and never changed, a rating's `max` may rise but never fall, and an option is added or renamed, never removed, so history labels every value by the options the Attribute holds. A default applies to an Object's Attribute and never to a unique one, nor to a record, person, or address; `default_value` is checked as a value of the Attribute, and fills each value a new Record is given none of, by `create-record` and by `start-case` alike; it never changes a Record after it is made. A built-in or archived Attribute is not changed, and archiving an Attribute that the current version of a Process names, wherever verification looks one up, or that its intake Form's current version sets, is refused.

## Processes and Cases

| Table | Key fields | Phase |
|---|---|---|
| `processes` | `project_id`, `object_id` (the Object whose Records its Cases are about; its Attributes plus the Process's own are a Case's facts, by slug), `name`, `slug`, `current_version_id`, `archived_at` (reserved: nothing archives a Process, Form, or Policy yet, so no read filters by it) | 1 |
| `process_versions` | `process_id`, `version_number`, `definition` (jsonb), `definition_schema_version`, `verification_report` (jsonb), `sentences` (jsonb: each part of the definition in the engine's sentence, by id, as saved), `changes` (jsonb: a sentence for each change from the version it replaced, as saved), `source` (jsonb: kind, text, file_id; null when authored in the editor); the saver is `created_by_actor_id` | 1 |
| `cases` | `project_id`, `process_id`, `process_version_id`, `record_id`, `intake_form_response_id`, `number`, `title` (a projection of the Record's display name, below), `version` (the sequence of the last history entry), `final_state`, `started_at`, `ended_at`, `calendar` (the working calendar the Case counts in now, in the engine's shape: the Organization's when the Case started, until an administrator recomputes open deadlines, whose `reevaluate` entry records the calendar before and after in `detail.calendar`, so a read as of an instant takes the one in force then from the history; null counts in UTC, every day, wave 4), `external_source`, `external_id`, `external_url`, and `external_app` (the request's reference in the system that sent it and the slug of the App that sent it, null for a person; source and id together or neither; one Case per reference and sender in an Organization, by a unique index; wave 5, ADR 0014, section 3); an index on `project_id, updated_at, id` orders a Project's list, and a partial one over open Cases (`final_state IS NULL`) serves the reads of active Cases | 1 |
| `case_requirements` | `case_id`, `requirement_id`, `kind`, `enforcement`, `status` (`not_applicable` \| `open` \| `satisfied` \| `waived` \| `vetoed` \| `withdrawn`), `awaiting_reconfirmation` (the evaluation reads the Requirement as awaiting reconfirmation, which `status` stores as `satisfied`), `origin` (`definition` \| `added` \| `condition`), `spec` (jsonb, for added Requirements and Conditions), `opened_at`, `due_at`, `created_by_history_id`, `closed_by_history_id` | 1 |
| `assignments` | `case_requirement_id`, `assignee_actor_id` (null = any eligible Actor), `assignee_role` (the Role a pool Assignment waits on; null when an Actor is named; a pool moved to another Role is a new row; an open row is keyed by Case Requirement, assignee, and Role, so pools on two Roles, such as an escalation's (2), are both asked), `barred_actor_ids` (on a pool, the Actors it does not ask although they hold its Role: those separation of duties bars and those who already decided; empty when an Actor is named), `office_party_id` (2), `due_at` (the deadline as asked when the row opened; live reads take the Case Requirement's), `status` (`open` \| `completed` \| `no_longer_needed` \| `cancelled`), `completed_by_history_id`, `closed_at` (the clock's instant of the close: a command's entry, or a projection repair's own), `reminders_sent` and `reminders_max` (the reminders sent while it waited and the cap in force when it opened, wave 4; each sent is an `assignment.reminded` event), `reminded_at` (when the last one went out, so a chain started again never sends one twice); a partial index on `id` over open rows serves My work and its count | 1 |
| `case_participants` | `case_id`, `actor_id`; who a Case is their own to: its starter, each Actor an Assignment named, each Actor who decided; one row per Case and Actor, keyed by the id of the row it came from, written by triggers on `cases`, `assignments`, and `decisions`, and on `check_runs` for the Check Actor (A) once a run of a Check whose setting in force is `decide` joins the Case, and never changed; read by `own_case_ids()` ([Tenancy and authorization](tenancy-and-authorization.md), Case ownership) | 1 |
| `member_offices` | `member_id`, `party_record_id` | 2 |
| `delegations` | `project_id`, `from_actor_id`, `to_actor_id` (never the delegator), `requirement_kinds[]` (at least one of `review`, `approval`, `submission`), `starts_at` (never before it was made), `ends_at` (after `starts_at`, and at most five years after it), `revoked_at`; a soft write, never deleted; `loadCase` reads its Project's rows not ended or revoked by the instant it reads at, whose delegate still holds the standing; indexed by delegate and Project for My work | 2 |

`case_requirements` is the durable state of each obligation on a Case; `blocked` and `needs_reconfirmation` are derived, and Stage and Milestone state are derived from it and from history. Assignments are a projection: one per Case Requirement per designated Actor, or one with a null assignee under an `any` rule and a Role policy; a Role grant or its revocation, a Member's arrival or removal, or archiving a `text` Attribute enqueues `reproject-open-cases`, which the System runs once the change commits, enqueuing `rebuild-projections` for each open Case it touches, so a Case the person making the change does not read is repaired too; inviting or disabling a Party's External Participant (2) enqueues `rebuild-projections` for each open Case that names the Party. The other repairs are listed under Projections. The change binds at once, since permissions are read live; who an open Case lists as asked catches up within seconds.

## Evidence: Documents, Forms, Policies

| Table | Key fields | Phase |
|---|---|---|
| `document_types` | `slug`, `name`, `content_types[]` (2), `archived_at` | 1 |
| `documents` | `project_id` (null = Organization-level), `document_type_slug`, `name`, `current_version_id` (moves only when a Version is `ready`), `archived_at` | 1 |
| `document_versions` | `document_id`, `version_number`, `file_id`, `status` (`received` \| `processed` \| `ready` \| `failed`; forward-only), `failure_reason`, `source` (`upload` or a provider), `source_item_id`, `source_version`, `source_account`, `source_changed_at` (set once when the source reports a change after this Version; never on an upload), `ready_at` (set once, in the update that moves `status` to `ready`; the current Version at an instant is the highest `version_number` whose `ready_at` is at or before it), `channel`, `note` (at most 1,000 characters) | 1 |
| `renditions` | `document_version_id`, `kind` (`text`; `pdf`, `thumbnail`, `accessible`, `embedding`, `summary` are 3), `file_id` or `content`, `run_id` (3) | 1 |
| `files` | `storage_key`, `sha256`, `size_bytes`, `content_type`, `original_name`, `channel` | 1 |
| `pending_uploads` | `id` (the File id in the storage key), `project_id` (nullable), `document_id` (null for an emailed upload, whose Document is created when it is attached), `storage_key` (unique), `content_type`, `size_bytes`, `expires_at`, `confirmed_at`; an upload reserved before its bytes arrive, confirmed once, read by its creator; the worker deletes expired rows, and the objects of those never confirmed | 1 |
| `forms` | `project_id` (nullable), `name`, `slug`, `current_version_id`, `archived_at` | 1 |
| `form_versions` | `form_id`, `version_number`, `schema` (jsonb: typed fields by slug, each optionally naming the Attribute an intake response seeds); the saver is `created_by_actor_id` | 1 |
| `form_responses` | `project_id`, `form_version_id`, `values` (jsonb), `channel`, `submitted_at` (the clock port's instant); the submitter is `created_by_actor_id` | 1 |
| `evidence` | `case_id`, `case_requirement_id` (nullable), `kind` (`document` \| `form_response`; `reference` is 2), `document_version_id` with its `document_id` (one key to the Version's Document and id, which a Document's read policy reads), or `form_response_id`, `role`, `supersedes_evidence_id`, `channel`, `history_id` | 1 |
| `policies` | `project_id` (nullable), `name`, `slug`, `citation`, `current_version_id`, `archived_at` | 1 |
| `policy_versions` | `policy_id`, `version_number`, `text`, `effective_from`, `effective_until` (after `effective_from` when set), `source_url`; the saver is `created_by_actor_id` | 1 |

`policy_versions.effective_until` is the first day the version is no longer in force. Both dates are UTC days from 00:00 UTC: a version is in force at an instant when its `effective_from` is at or before it and its `effective_until` is after it. Versions may overlap: when two cover a day, the one with the later `effective_from` is in force, whatever order they were saved in; on the same start day, the higher version number. A version saved to start on a later day takes over without ending the one before.

A Requirement's cited slug resolves to the Case's Project's Policy when one exists, and to the Organization's otherwise.

### Form schema

A Form version's `schema` is `{ schemaVersion: 1, fields[] }`. A field has a `slug`, a `label`, a `type` (`text`, `number`, `currency`, `date`, `timestamp`, `checkbox`, `select`, `multi_select`, `email`, `phone`, `record_reference`), `required`, `options` for the select types, optionally a `description` that says what it asks for, optionally the `attribute` of the Process's Object it seeds when a response starts a Case, and, on a currency field and no other, its `currency`, the ISO 4217 code of the one currency a value may be in. Every problem with a schema is named at its path, all at once: a label is required ("Enter a label.") and at most 200 characters ("A label is at most 200 characters."), a form has at most 200 fields ("A form has at most 200 fields."), a slug is lowercase letters, digits, and underscores and names one field ("Two fields have the slug reason."), a select or multi-select field has at least one option ("Add an option."), each labelled and each id once, and no other field takes options ("Only a choice field takes options."). A `record_reference` field saves to a `record_reference` Attribute and is limited to that Attribute's Object: it carries no Object of its own, so it names its `attribute` ("A record field saves to an attribute."), and `start-case` refuses a Record of another Object at the field as an edit of the Record refuses it ("Supplier must be a record."). A response's `values` are keyed by field slug, checked against the field types, and refused when they name a field the schema lacks. Files are deduplicated by `sha256` within an Organization only, by lookup: the service reuses a File it can see with the same hash and otherwise inserts a new row. The hash is indexed, not unique, so a hash never reveals content the caller cannot see. Policy versions carry effective dates for `as_of` reads.

## History and Decisions

```
case_history                  -- append-only; one row per command applied
  id, organization_id, project_id, case_id, process_version_id
  sequence          bigint    -- per-Case, 1..n, unique with case_id
  command           text      -- registry name with underscores: start_case | decide | reconfirm | add_evidence
                              -- | set_fact | reevaluate | add_requirement | remove_requirement | waive_requirement
                              -- | override_veto | reassign | reopen_requirement | close_case | reopen_case | migrate_case
  case_requirement_id, attribute_value_id     -- a Decision names its entry by decisions.history_id
  actor_id, authority, on_behalf_of_actor_id, channel
  reason            text      -- required where the Process definition says so
  enforcement       text      -- of the Requirement, on waive_requirement, override_veto, remove_requirement
  requirement_statuses_before jsonb, requirement_statuses_after jsonb   -- { requirement_id: status }
  milestones_before text[], milestones_after text[]
  evidence_ids uuid[], policy_version_ids uuid[]
  xid               text      -- pg_current_xact_id(), returned to the client
  detail            jsonb     -- what the engine recorded with the command and needs back to rebuild the Case state:
                              -- the changes (added, removed, waived, reopened, returned, overridden, migrated, ended, case_reopened, with the
                              -- snapshot of an added or removed Requirement), when Requirements opened, a reassignment,
                              -- the attributes a re-evaluation read or a reopening found changed, a migration's difference,
                              -- and the deadline of each Requirement the command set or moved (2), with the one it had when it
                              -- moved; shape in packages/schemas
  run_id            uuid      -- 3
  check_run_ids     uuid[]    -- A: every Check run a submit rested on, `advise` included; NOT NULL, default '{}'
  check_overrides   jsonb     -- A: each run submitted past, with the reason: [{ check_run_id, check_id, reason_kind, reason }]; NOT NULL, default '[]', an array
  subject_actor_id  uuid      -- A: the Actor whose session and grants the command ran under, beside actor_id, who issued it; NOT NULL. Until a session acts for another Actor the two are equal
  occurred_at, idempotency_key
```

```
decisions                     -- immutable except the supersession pointer
  id, organization_id, project_id, case_id, case_requirement_id, history_id
  requirement_name_snapshot, outcome, effect
  actor_id, actor_display_name_snapshot, authority, on_behalf_of_actor_id, office_party_id (2), channel
  rationale, evidence_ids, policy_version_ids, due_at_snapshot
  reconfirms_decision_id      -- on a reconfirmation, the Decision it affirms
  check_run_ids               -- A: the Check runs behind a Decision made by a Check; NOT NULL, default '{}'
  asks                        -- A: jsonb array, NOT NULL, default '[]'; the asks of a Return, each with its id, what it is about, its sentence, its origin, and the run that suggested it
  superseded_by_history_id    -- set once, from null
  identification_method       -- how the person who recorded it was identified (Security, Identification at decision):
                              -- signed_in | email_link | email_link_signed_in | participant_link | chat_connected
                              -- | chat_same_tenant | api_token | check | system | agent; NOT NULL
  identity_provider           -- the sign-in issuer (members.idp_issuer) for signed_in, email_link_signed_in, chat_same_tenant; else null
  sign_in_methods             -- wave 5: the amr methods of the session's sign-in, for signed_in and email_link_signed_in; else null
  sign_in_context_class       -- wave 5: its acr class; null when the provider sent none
  signed_in_at                -- wave 5: its auth_time; null when the provider sent none
  sign_in_factors             -- wave 5: multi | single, read from those (Security, Identification at decision); null when they say neither
  reauthenticated_at          -- reserved for the high-assurance mode (designed, not built): when the person signed in again to decide; null
  signature_meaning           -- reserved for the high-assurance mode: the meaning the signature carries, as printed; null
  occurred_at
```

```
case_opens                    -- append-only; the first open of an Assignment or a cited Version by one person
  id, organization_id, project_id, case_id
  actor_id                    -- who opened it, whatever session the page was read under
  assignment_id               -- the Assignment first opened, or null
  document_version_id, document_id   -- the Version first opened, one key with its Document, or null; exactly one of the two is set
  channel                     -- web | email | teams | slack (the web app opened from an approval card's link, or OfRecord's tab in Teams)
  opened_at                   -- the clock's instant
  -- unique (assignment_id, actor_id) and (case_id, document_version_id, actor_id), so at most once per person per object
```

```
assignment_notices            -- append-only; when an Assignment's notice went out, the one narrow read of the notices
  id                          -- the notice's own id, or the chat card's, as case_participants is keyed by its source row
  organization_id, project_id, case_id, assignment_id
  channel                     -- email | teams | slack
  sent_at                     -- notifications.sent_at, or the card's instant when the platform first held its message
  -- written by triggers as notifications.sent_at is set (assigned, reassigned, returned, resent) and as
  -- chat_cards.message_id is first set; never the recipient, the kind, or the content (ADR 0012)
```

1. A command is written in the same transaction as its state changes. The transaction locks the `cases` row (`FOR UPDATE`) and assigns `sequence = last + 1`; a trigger refuses any other number and sets `cases.version` to it, so history has no gaps.
2. Refused commands are not history; they are written to `audit_events` after the refused transaction rolls back.
3. Every `decide` and `reconfirm` produces a `decisions` row, with how its person was identified, read from the caller as the registry received it: an approval card's identity basis, an emailed link and any session it needed, an API token, a Check, the System, or else a web session. `case_opens` is a soft write, never a command and never in the history: the web app's case page and My work's pane record the first open of each open Assignment that waits on the reader (by the predicate My work lists by) and of each Evidence item's Version they open; the emailed page records its link's Assignment on the first post through the link, never on showing the page, which a mail scanner fetches too, and each file downloaded from it. It is read by the Audit package's certificate and nothing else. Snapshots let the Audit package render after a Requirement is renamed, a deadline changes, or a Member leaves.
4. `decisions.superseded_by_history_id`, `evidence.supersedes_evidence_id`, and `case_requirements.opened_at` are written by the service from the engine's command result; the engine derives supersession and opening from history, never from these columns. `case_history.detail` is the source the engine's changes are loaded from; a Requirement snapshot in a removal is copied to `case_requirements.spec`. A `migrate_case` row carries the new `process_version_id`; the row before it gives the old.
5. `case_requirements.status` stores the engine's status with `blocked` as `open` and `needs_reconfirmation` as `satisfied`, since both are derived; `awaiting_reconfirmation` beside it says which satisfied rows the evaluation reads as awaiting reconfirmation, so a Case list reads overdue as the evaluation does. A closed Assignment carries `completed_by_history_id` when a command closed it, whatever the reason, and none when a projection repair did; every close sets `closed_at`, which `as_of` reads compare, falling back to the closing entry for rows closed before the column existed. An open Assignment reads its `created_at` as its `updated_at`, since what changes on an open row (`barred_actor_ids`, a restored `assignee_role`) is bookkeeping.

## Collaboration and access

| Table | Key fields | Phase |
|---|---|---|
| `comments` | `case_id` or `record_id`, `parent_comment_id`, `body` (markdown, read by `@ofrecord/schemas/comment-markdown`; the first body, kept as written), `author_actor_id`, `channel`, `deleted_at`, `deleted_by_actor_id` | 1 |
| `comment_versions` | `project_id`, `case_id` or `record_id` (copied from the comment, so a version is read as its comment is), `comment_id`, `body`, `created_at`; every body a comment has had, its first under the comment's own id, written by its author alone; the body as of an instant is the newest version by then (index on `comment_id, created_at`) | 1 |
| `case_reads` | `project_id`, `case_id`, `actor_id`, `read_through`, `updated_at`; how far a Member has read a Case's comments, one row per Case and Actor, its own alone, read by the send job to drop a notice already read; `read_through` only moves forward and is the only column that changes (comments carry an index on `case_id, created_at` for the counts) | 1 |
| `notification_preferences` | `actor_id`, `kind` (`mentioned`, `replied`, `decided`, `commented`, or `checks_ceiling_raised`, the kinds a Member may change), `mode` (`immediate`, `daily`, or `off`), `updated_at`; how a Member hears of one kind of notice, one row per Actor and kind (unique on `organization_id, actor_id, kind`), its own alone, read by the System Actor that records each notice and sends the summary; no row means the kind's default, `daily`, or `off` for `decided` and `commented`; `mode` is the only column that changes. A mutable row, as `case_reads` is: a setting of the Member's own, not a record of any Case. The kinds that ask for work are not in the list, so the database refuses a row that would hold one | 2 |
| `inbox_states` | `project_id` and `case_id` (null for a notice about no Case), `actor_id`, `group_key` (`case:<case id>`, or `notice:<notice id>` for a notice with no Case), `read_through`, `done_through`, `snoozed_until`, `snoozed_at`, `unsnoozed_at`, `marked_unread_at`, `updated_at`; a Member's own state of one group of their inbox ([ADR 0012](adr/0012-inbox-personal-notification-state.md)), one row per Actor and group (unique on `organization_id, actor_id, group_key`), its own alone, read and stamped by the System Actor's job that ends a snooze. Read and Done are high-water marks over the group's notices: a notice newer than `read_through` is unread, and one newer than `done_through` brings a Done group back with only what is new, as Linear's inbox does. A snooze hides the group until `snoozed_until` unless a notice newer than `snoozed_at` arrives; its end stamps `unsnoozed_at`. A mutable row, as `case_reads` is: the Member's own view, not a record of any Case, so it is never in an Audit package | 3 |
| `case_follows` | `project_id`, `case_id`, `actor_id`, `following`, `updated_at`; a Member's explicit Follow (`true`) or Unfollow (`false`) of a Case, one row per Case and Actor, its own alone, read by the System Actor that tells a Case's followers; it overrides following by taking part (starting the Case, being asked on it, deciding on it, commenting on it, or a mention or reply in it); `following` is the only column that changes | 3 |
| `views` | `project_id`, `name`, `target` (`cases` \| `records`), `process_id` or `object_id`, `definition` (jsonb, a saved `list-cases` query), `definition_schema_version`, `owner_actor_id`, `is_shared`; `object_id` is reserved for Record views, which Phase 1 does not save, so it is always null | 1 |
| `magic_links` | `project_id`, `token_hash`, `actor_id`, `assignment_id`, `expires_at`, `used_at`, `revoked_at`, `opened_at` (wave 4: the first GET of its page, so a link never opened before it expired is reported); bound to one Actor and one Assignment; purged by the worker a day past `expires_at` | 1 |
| `unsent_texts` | `actor_id` (the writer), `project_id` (its case's or Record's, null for a Record of no Project), `case_id` or `record_id` (exactly one), `place` (`comment`, `reply:<comment id>`, `reason:<requirement id>`, `asks:<requirement id>`), `body` (up to 20,000 characters, empty once sent or cleared), `client_at` (when the writer's device made the change; an older save is ignored); one per writer, subject, and place; the writer's alone, outside the record, emptied when sent or cleared and purged by the worker 30 days after `updated_at` ([API and MCP surface](api-surface.md), Collaboration) | wave 4 |
| `delivery_failures` | `project_id`, `case_id`, `assignment_id`, `notification_id` (null for `unopened`), `magic_link_id` (the link not opened, unreferenced since links are purged), `actor_id` (the person the notice was for), `failure` (`bounced`, `blocked`, `complained`, `unopened`), `raised_requirement_id` (the acknowledgement raised for it, or null), `said` (the provider's words, at most 500 characters, for the audit alone), `occurred_at`; append-only, one per notice and failure and one `unopened` per Assignment and person; read as its Case ([API and MCP surface](api-surface.md), Notices, Delivery failures) | wave 4 |
| `sessions` | `token_hash`, `actor_id` (its Member is the one with that Actor), `id_token_encrypted` (the provider's ID token through the KMS port, for the sign-out hint), `sign_in_methods`, `sign_in_context_class`, `signed_in_at` (wave 5: the ID token's `amr`, `acr`, and `auth_time`, each null when absent, which a Decision on this session records), `last_seen_at`, `expires_at`, `revoked_at`; a signed-in browser | 1 |
| `email_addresses` | `address` (lower-case, unique per Organization), `state` (`bounced` \| `blocked` \| `complained`: the last failure the provider reported for mail to it, a complaint never weakened to a later bounce or block while it stands), `failed_at`, `notification_id` (the notice whose failure set it), `cleared_at` and `cleared_by_actor_id` (both or neither: whoever sent a notice to it again; a later failure sets it again). Per address, as Linear and Slack mark a bouncing address: a reminder or due-soon warning to it is dropped `address_suppressed` while it stands, and `list-members` and a Party's people show it ([API and MCP surface](api-surface.md), Notices). Read by the Organization's Members, who list its addresses already | org | wave 5 |
| `notifications` | `project_id` (null for an invitation and for a job-failure notice about an Organization-level Document), `case_id`, `assignment_id` (null only for `job_failed`, `invited`, `mentioned`, `replied`, `checks_ceiling_raised`, `digest`, `decided`, and `commented`), `actor_id` (the recipient), `kind` (`assigned`, `reassigned`, `returned`, `overdue`, `resent`, `job_failed`, `invited`, `mentioned`, `replied`, `checks_ceiling_raised` (A), `digest` (2, the daily summary, about no Case), `decided` and `commented` (3, a decision or a comment on a Case the recipient follows, emailed only when the recipient chose it); `mentioned`, `replied`, `decided`, and `commented` always name their `case_id`), `key` (unique per Organization: `<kind>:<assignment>:<actor>`, `<kind>:<comment>:<actor>` for a mention, a reply, or a comment, `decided:<decision>:<actor>`, `resent:<link>`, `job_failed:<job>:<actor>`, `audit-watch-sweep:<project>:<slug, subaward.<slug>, or value>:<actor>` for what the single audit watch's sweep tells once, and `audit-watch-party:<project>:<party>:<fiscal year end>:<actor>` for a year it did not start, for want of a subaward or as `start-case` refused it (2), `invited:<audit entry>`, `invited:<member>` for an operator's new organization, `checks_ceiling_raised:<audit entry>:<actor>`, or `digest:<actor>:<YYYY-MM-DD>`, one summary per person per day of their own), `send_after` (five minutes after the comment for a mention or a reply), `sent_at`, `dropped_at`, `drop_reason` (`closed`, `not_eligible`, `no_email`, `case_ended`, `comment_deleted`, `not_mentioned`, `read`, `preference` (the recipient turned the kind off, as `decided` and `commented` are by default, recorded so as it is written), `digested` (a held notice the daily summary told of), `external_off` (2: an External Participant's notice where the deployment sends them no links), `undeliverable` (wave 4: the mail provider refused it at once, recorded in `delivery_failures`), `address_suppressed` (wave 5: a reminder or due-soon warning to an address whose mail failed, until a notice is sent to it again; `email_addresses`)), `provider_message_id`, `held` (2: the recipient hears of it in the daily summary, set as it is written and never changed; a held notice has no send job, and `notifications_held_idx` finds those still unsent and undropped by recipient; only `mentioned`, `replied`, `decided`, `commented`, and `checks_ceiling_raised` are held), `detail` (jsonb; a summary's lists the notices it told of, `notification_ids`, with its `day` and `time_zone`); a record per notice, delivered by a job through the email port (package 7), and listed in its recipient's inbox whatever its email did ([ADR 0012](adr/0012-inbox-personal-notification-state.md)); read by its recipient and the System Actor alone | 1 |
| `audit_events` | `kind`, `actor_id`, `channel`, `subject_kind`, `subject_id`, `detail` (jsonb), `occurred_at` | 1 |
| `events` | `sequence` (the change feed's order and every `sync_id` (ADR 0011): an identity assigned while the writer holds its Organization's events lock until commit, so it rises in commit order within an Organization), `project_id` (null for Organization-level subjects), `type`, `subject_id`, `case_id` (required, by CHECK, for an event about a Case, an Assignment, or Evidence), `payload` (jsonb), `occurred_at` | 1 |
| `jobs` | `kind`, `payload`, `key` (dedupes identical pending work per Organization), `run_at`, `locked_at`, `locked_by` (the lease holder; every settle is guarded by it), `attempts`, `last_error`, `completed_at`; a job that ran out of attempts is completed with its error | 1 |
| `idempotency_keys` | `actor_id`, `key`, `operation`, `request_hash`, `state` (`in_flight` \| `completed`), `status`, `response` (jsonb), `sync_id` (the `meta.sync_id` a success answered, null on a stored refusal), `started_at`, `expires_at`; the stored answer a repeated write replays | 1 |
| `shares` | `case_id`, `recipient_kind`, `recipient_organization_id` or `recipient_actor_id`, `scope` (jsonb), `granted_by_actor_id`, `revoked_at` | 2 |
| `share_requirements`, `share_attributes` | `share_id`, `requirement_id`, `actable` / `share_id`, `attribute_id`; written with the Share for RLS joins | 2 |
| `chat_identities` | `actor_id`, `platform` (`teams` or `slack`), `tenant_id` and `user_id` (the Entra tenant and object id; for Slack, the Enterprise organization's id where the workspace is in one, else the workspace's, and the Slack user id), `app_user_id` (Teams' `29:` id), `display_name`, `basis` (`connected` or `entra_same_tenant`), `service_url` and `conversation_id` (where the app last heard from the account), `connect_nonce` (the Connect token's, unique, so it works once), `revoked_at`; one live row per account in an Organization (ADR 0014) | 2, built |
| `chat_workspaces` | `platform` (`slack`), `tenant_id` (the Enterprise organization's id for an org-wide install or a workspace in one, else the workspace's), `team_id`, `enterprise_id`, `name`, `scopes` (as Slack granted them), `token_sealed` (the bot token, sealed through the KMS port; cleared once ended at Slack), `revoked_at` and `revoked_by_actor_id` (an administrator's removal; no Actor when Slack ended the token); one live row per tenant in an Organization; read in the Organization (ADR 0014, wave 5) | 2, built |
| `chat_cards` | `project_id`, `case_id`, `assignment_id`, `actor_id`, `chat_identity_id`, `platform`, `state` (`open`, `recording`, `decided`, `refused`, `failed`, `closed`), `line` (the refusal, or the line an open copy says), `shown_version` and `evidence_ids` (what the copy showed when it was posted, kept for diagnosis; a press decides on the version and Evidence its own button carries), `service_url`, `conversation_id`, `message_id` (Slack's message `ts`), `revision` and `rendered_revision` (each change, and the last the platform holds); one copy per Assignment, person, and platform; read as its Case, written by the System Actor | 2, built |
| `chat_interactions` | `project_id`, `case_id`, `chat_card_id`, `platform`, `interaction_id` (unique per Organization and platform), `actor_id`, `outcome`; each press of a decision button, once; append-only | 2, built |
| `oauth_clients` | `client_id` (a metadata document's https address, or the registration OfRecord issued), `kind` (`metadata_document`, `registered`), `name`, `slug` (its channel, `mcp:<slug>`, the Organization's alone, revoked rows included), `redirect_uris`, `access` (`read`, `write`), `api_version` (its pin, ADR 0015, section 4), `revoked_at`, `revoked_by_actor_id`; the Organization's list of MCP and OAuth clients (ADR 0013, section 9), one live row per client id; revoking keeps the row | 2, built (wave 5) |
| `oauth_grants` | `oauth_client_id`, `actor_id` (the Member it acts as), `scope` (`read`, `read write`), `resource` (the MCP endpoint, RFC 8707), `redirect_uri`, `code_hash`, `code_challenge` (PKCE S256), `code_expires_at`, `code_used_at`, `access_hash`, `access_expires_at`, `refresh_hash`, `refresh_expires_at`, `previous_refresh_hash`, `revoked_at`; one Member's connection of one allowed client, every secret stored as its SHA-256 and found by that hash before an Actor is bound (`app.oauth_secret_hash`), as a session is; a used code or a replaced refresh token presented again revokes it | 2, built (wave 5) |
| `installations` | `slug` (its channel, `app:<slug>`; one live Installation per slug), `name`, `actor_id` (its App Actor, unique), `client_id` (unique, found before any Actor is bound by `app.installation_client_id`), `secret_hash`, `public_key` (a JWK, or null), `api_version` (its pin, ADR 0015), `version`, `manifest` (jsonb, the version granted: Scopes with purposes, hosts, requirements), `sensitive[]` (the tier 2b operations an administrator ticked), `project_ids[]` (at least one), `pending_manifest` and `pending_at` (a version that asks for more, granting nothing until approved), `approved_by_actor_id`, `approved_at`, `uninstalled_at` and `uninstalled_by_actor_id` (together, once); the row is kept (ADR 0014, section 1) | org | 2 |
| `installation_tokens` | `installation_id`, `token_hash` (unique, found by `app.installation_token_hash` before any Actor is bound), `operations[]` (null for every operation granted), `assertion_jti` (unique per Installation, so a signed assertion works once), `expires_at` (an hour), `revoked_at` | org | 2 |
| `signing_secrets` | `webhook_id` or `installation_id` (exactly one), `ciphertext` (encrypted through the KMS port, bound to the Organization and owner), `hint` (its last four characters), `expires_at` (set when a newer one replaces it; both sign until then) | org | 2 |
| `webhooks` | `owner_actor_id` (a Member or an App Actor, whose reading decides what it delivers), `installation_id` (null for a Member's), `url`, `description`, `events[]` (empty for every type), `api_version` (its owner's pin when made), `status` (`active`, `disabled`), `disabled_reason` (`by_owner`, `failing`), `disabled_at`, `cursor` (the last event sequence read), `deleted_at`, `deleted_by_actor_id` | org | 2 |
| `case_callbacks` | `project_id`, `case_id`, `installation_id`, `url`, `expires_at` (a year at most), `cursor`, `ended_at` and `end_reason` (`case_ended`, `cancelled`, `expired`, `receiver_ended`, `uninstalled`), together, once (ADR 0014, section 3) | case | 2 |
| `webhook_deliveries` | `webhook_id` or `case_callback_id` (exactly one), `event_id`, `event_type`, `body` (the thin body as sent), `status` (`pending`, `delivered`, `failed`, `cancelled`), `attempts`, `next_attempt_at`, `delivered_at`; its id is the `webhook-id` every try sends; kept 30 days after its last try once settled, then deleted by the worker with its tries ([Security](security.md), Retention) | org | 2 |
| `webhook_delivery_attempts` | `delivery_id`, `number` (unique per delivery), `requested_by_actor_id` (who sent it again by hand; null for the schedule's), `url`, `request_headers` (signatures shortened, never a secret), `status_code`, `response_body` (its first 2 KB), `response_headers`, `error`, `duration_ms`, `attempted_at`; never changed, deleted only by the worker 30 days after the try | org | 2 |
| `drafts`, `permission_rules` | the Draft and the rule layers of [ADR 0013](adr/0013-assistant-and-outside-clients-draft-what-is-sensitive.md), specified there; a Draft is its owner's alone | 2 |
| `runs`, `reports`, `report_templates`, `submissions`, `packages`, `schedules`, `case_mailboxes` | | 3 |

`audit_events` records what the case history does not: sign-ins, magic-link use, Role changes, rejected completions, exports. It has the same grants as the case history. `events` is the replication log ([ADR 0011](adr/0011-events-are-the-replication-log.md)): the ordered change feed the SSE stream, `get-sync-delta`, and later webhooks read, naming the rows each change touched; the history tables stay the source of truth, and it is not consulted for audit. An event about a Document, Record, Comment, or View is read only where its subject is, a View's by its owner unless the View is or was shared, and an inbox event's (`notification.created`, `inbox_state.changed`) by the Member its payload names alone, as their notices and `inbox_states` rows are theirs; the System Actor reads every one, and its writer every one but an inbox event, which a notice's is written as the System Actor so whoever caused a notice never learns who was told. A trigger refuses an event that names a Case and whose Project is not the Case's.

## Checks

| Table | Key fields | Scope | Phase |
|---|---|---|---|
| `check_runs` | `process_id`, `process_version_id`, `check_id`, `check_snapshot` (jsonb: the Check as authored in that version), `attached_to` (`form` \| `document_type` \| `requirement` \| `return_ask`), `moment` (`filling` \| `upload` \| `submit` \| `return` \| `decide`), `case_id` (null until a Case exists; set once), `case_requirement_id`, `decision_id` and `ask_id` (for an ask), `inputs` (jsonb: per input what it read, its source, its label, its reference, its SHA-256, its length, whether it was cut, and whether it was sent; for a `value` answer the field or fact compared with trails the reads as `source: "compare"`, never sent), `input_hash`, `questions` (jsonb, as sent), `answers` (jsonb, as returned), `result` (`clear` \| `concern` \| `unsure` \| `unavailable`), `unavailable_reason` (`timeout` \| `model_error` \| `no_text` \| `input_missing` \| `unsupported` \| `refused`; exactly when unavailable), `confidence`, `compared` (jsonb: for a `value` answer, the value found, as parsed, the value compared with and its label, the operator, `within`, and the outcome), `steering_suspected`, `setting_authored`, `setting_in_force`, `threshold`, `sampled`, `adapter`, `model_name`, `model_version`, `input_units`, `output_units`, `latency_ms`, `channel`, and `created_at` and `created_by_actor_id`, the Actor who asked, as on every table | org + project | A |

One row per answer a model gave to one Check over one set of inputs ([Assisted submission](assisted-submission.md)). A run stores no submitted text: each input is a reference to its row and the SHA-256 of the text read, before any cut, and a draft value that has no row yet is stored by hash alone. `input_hash` binds the run to the Check's question, its answer type, its inputs in order, and, for a `value` answer, the field or fact it is compared with; a submit counts a run only while that hash matches the rows it has locked. Rows are never updated or deleted, except `case_id`, which `start-case` sets once from null on the runs its intake rested on. A run with a Case is read as its Case is; a run without one is read by the Actor who asked for it. Scores are derived from these rows and the case history on every read and are never stored.

## Audit packages

| Table | Key fields | Phase |
|---|---|---|
| `audit_packages` | `project_id`, `case_id` (null for a package of several Cases (2), which `audit_package_cases` names), `case_filter` (2; the terms of the `list-cases` filter it was asked for by, as the package's `filter.list_cases` prints them, else null), `as_of`, `formats` (a non-empty subset of `pdf` \| `json` \| `csv`), `include_file_content` (default true: the cited Evidence Versions' bytes go in the package; [Audit package](audit-package.md), Files), `status` (`queued` \| `ready` \| `failed`), `failure_reason` (exactly when failed), `file_id` (the ZIP, exactly when ready), `package_hash` (the SHA-256 of `package.json`, which the manifest and the PDF cover print; the ZIP's own hash is the File's `sha256`) and `manifest_hash` (SHA-256), `generator_version`, `generated_at` (all four exactly when ready), `signing_key_id` (wave 5: the fingerprint of the key that sealed it, written as it becomes ready; [Audit package](audit-package.md), The seal), `timestamped_at` and `timestamp_authority` (wave 5: the time a trusted authority stamped its package hash at, and its host, both or neither, written as it becomes ready), `case_numbers` (the numbers of the Cases it holds, lowest first, written as it becomes ready; null on a package from before wave 4's fix, which the public check answers with none; [Security](security.md), Verifying a package), and, before any Actor is bound, a session naming a package hash reads the ready rows with that hash alone; the requester is `created_by_actor_id`, which the API answers as `generated_by_actor_id`; read as [Tenancy and authorization](tenancy-and-authorization.md), Case ownership, says | 1 |
| `audit_package_cases` | `project_id`, `audit_package_id`, `case_id`, `position`; one row per Case a package of several Cases names, in its order, which is id order; insert-only; read as its package is | 2 |

A row is a request for one Case's package, or for a package of several Cases of its Project (2), as of an instant. It is queued, then finished once as ready or failed; the request never changes and the row is never deleted. Its File is visible to everyone who can see the package ([Audit package](audit-package.md)).

## Grants for the application role

The application connects as a login role granted `ofrecord_app` and sets that role at the start of every transaction, so the login role gains nothing by itself. Migrations run as the owner role.

| Table | SELECT | INSERT | UPDATE | DELETE |
|---|---|---|---|---|
| `case_history`, `audit_events`, `evidence`, `form_responses`, `renditions`, `files`, `events`, `case_participants`, `audit_package_cases` (2), `chat_interactions`, `*_versions` except `document_versions` (`comment_versions` among them) | yes | yes | no | no |
| `assignment_notices` | as its Case | the copy of a notice the session sees sent, or a card it sees posted, by trigger | no | no |
| `case_opens` | as its Case | the opener's own row, or the System Actor's, under which an External Participant's link is read, in a visible Project | no | no |
| `document_versions` | yes | yes | `status`, `failure_reason`, forward only, `ready_at` once with the move to `ready`, and `source_changed_at` once, by trigger | no |
| `decisions` | yes | yes | `superseded_by_history_id`, from null only | no |
| `attribute_values` | yes | yes | `active_until` only | no |
| `comments` | yes | yes | `deleted_at` and `deleted_by_actor_id` only | no |
| `case_reads` | own rows, and the System Actor's job | own rows, on a Case the session reads | `read_through` of own rows, forward only, by trigger | no |
| `inbox_states` | own rows, and the System Actor's job | own rows, on a Case the session reads or none | `read_through`, `done_through`, `snoozed_until`, `snoozed_at`, `unsnoozed_at`, `marked_unread_at` of own rows, and the System Actor's job | no |
| `case_follows` | own rows, and the System Actor | own rows, on a Case the session reads | `following` of own rows | no |
| `notification_preferences` | own rows, and the System Actor's jobs | own rows | `mode` of own rows | no |
| `magic_links` | with its Assignment, or in a Project where the session reads every Case, or its own hash before a session, or the worker for expired rows | yes | `used_at`, `revoked_at`, and `opened_at` once, by trigger | expired rows, by the worker |
| `sessions` | yes | yes | `last_seen_at` forward and `revoked_at` once, by trigger | expired rows, by the worker |
| `oauth_clients` (wave 5) | yes | yes | `revoked_at` and `revoked_by_actor_id` | no |
| `oauth_grants` (wave 5) | yes, or its own hash before a session | yes | `code_used_at`, the token hashes and their expiries, `previous_refresh_hash`, and `revoked_at` | no |
| `installations` (wave 5) | yes, or its client id before a session | yes | the manifest, its version and pin, name, key, ticked Scopes, Projects, the waiting version, who approved it and when, and `uninstalled_at` with who, once | no |
| `installation_tokens` (wave 5) | yes, or its own hash before a session | yes | `revoked_at` | no |
| `signing_secrets` (wave 5) | yes | yes | `expires_at` | no |
| `webhooks` (wave 5) | yes | yes | `url`, `description`, `events`, its standing, `cursor`, and `deleted_at` with who | no |
| `case_callbacks` (wave 5) | as its Case | in a visible Project | `cursor`, `ended_at`, `end_reason` | no |
| `webhook_deliveries` (wave 5) | yes, and the worker for a settled one last tried 30 days ago | yes | `status`, `attempts`, `next_attempt_at`, `delivered_at` | the worker, 30 days after its last try once settled |
| `webhook_delivery_attempts` (wave 5) | yes, and the worker for a try made 30 days ago | yes | no | the worker, 30 days after the try |
| `unsent_texts` (wave 4) | own rows, and the worker for rows untouched 30 days | own rows, about a case or Record the writer reads | `body` and `client_at` of own rows | own rows, and the worker's purge |
| `delivery_failures` (wave 4) | as its Case | yes | no | no |
| `email_addresses` (wave 5) | its Organization's Members | yes | `state`, `failed_at`, `notification_id`, `cleared_at`, `cleared_by_actor_id` | no |
| `external_participants` (2) | its Organization's | yes | `email` (wave 5) | no |
| `notifications` | its recipient's and the System Actor's | yes | `sent_at`, `dropped_at`, `drop_reason`, `provider_message_id`, once, by trigger | no |
| `views` | shared rows and own rows | own rows; shared only with `project.write` or `project.definitions.manage` | `name`, `process_id`, `definition`, `definition_schema_version`, `is_shared`: own rows, and shared ones with `project.definitions.manage`; sharing, or changing a shared one as its owner, needs `project.write` | as update |
| `jobs` | yes | yes | `run_at`, `locked_at`, `locked_by`, `attempts`, `last_error`, `completed_at` | completed rows |
| `idempotency_keys` | own rows, and the worker for expired rows | yes | `state`, `status`, `response`, `sync_id` of own rows, in flight to completed once | own in-flight rows and expired rows |
| `pending_uploads` | its creator, the System Actor, which uploads for an External Participant (2), or the worker for expired rows | its creator or the System Actor, into a visible Project or none | `confirmed_at` once, by trigger | expired rows, by the worker |
| `check_runs` (A) | rows with a Case, and own rows without one | yes | `case_id`, once, from null only, by trigger | no |
| `audit_packages` | yes | yes | `status`, `failure_reason`, `file_id`, `package_hash`, `manifest_hash`, `generator_version`, `generated_at`, `case_numbers`, `signing_key_id`, `timestamped_at`, `timestamp_authority`, queued to ready or failed once, by trigger | no |
| `organizations`, `roles`, `document_types` | yes | yes | no | no |
| `actors` | yes | yes | `disabled_at` of an External Participant (2) or an App Actor (wave 5) | no |
| `role_grants` | yes | yes | `revoked_at`, once, from null only, by trigger | no |
| `delegations` (2) | in a visible Project | one's own `from_actor_id`, or with `project.assignments.manage` to someone else | `revoked_at`, once, from null only, never before the row was made, by trigger, by the delegator or with `project.assignments.manage` | no |
| `project_audit_watches` (2) | in a visible Project | with `project.manage` | `process_id`, `starts_cases`, with `project.manage` | with `project.manage`, which turns the watch off |
| `actor_grants` (A) | yes | yes | `revoked_at`, once, from null only, by trigger | no |
| `projects` | yes | yes | `next_case_number`, `name`, `archived_at` | no |
| `organization_settings` (A) | in a visible Organization, or the worker across Organizations | its home Organization | `checks_ceiling`, `profile_ceiling_seen`, the four calendar columns, and the four reminder columns, in its home Organization | no |
| `members` | yes | yes | `idp_issuer`, `idp_subject`, `status`, `time_zone` | no |
| `objects` | yes | yes | `name`, `plural_name` | no |
| `attributes` | yes | yes | `name`, `is_required`, `is_unique`, `default_value`, `config`, `archived_at` | no |
| `records` | yes | yes | `updated_at`, which its trigger sets whatever is written, so a Record can be locked | no |
| `processes`, `forms`, `policies` | yes | yes | `current_version_id` | no |
| `documents` | yes | yes | `name`, `current_version_id`, `archived_at` | no |
| `cases` | yes | yes | `process_version_id`, `final_state`, `ended_at`, `title`, `calendar` (by the `reevaluate` entry of `recompute-deadlines` alone); `version` only by the history trigger, which runs as the owner | no |
| `case_requirements` | yes | yes | `kind`, `enforcement`, `status`, `awaiting_reconfirmation`, `origin`, `spec`, `opened_at`, `due_at`, `closed_by_history_id` | no |
| `assignments` | yes | yes | `assignee_role`, `barred_actor_ids`, `status`, `completed_by_history_id`, `closed_at`, `due_at` (granted since wave 4; an Assignment keeps the deadline as asked, and a live read shows its Requirement's), and `reminders_sent`, `reminders_max`, and `reminded_at`, which the reminder job keeps | no |

UPDATE is granted on named columns only, those the service writes, never on a whole table. Identity, tenancy, authorship, owner, and parent-key columns are not among them, so row-level security confines the rows `ofrecord_app` may change and the column grants confine what may change in them.

The schema test suite connects as `ofrecord_app` and asserts each forbidden statement fails.

## Projections

`case_requirements.status` and `awaiting_reconfirmation`, `assignments`, and the `cases` columns `final_state` and `ended_at` are derived from history and Decisions; `cases.version` is set by the history trigger (rule 1), so the rebuild does not touch it. A rebuild job, `rebuild-projections`, repairs one Case under its row lock and runs in tests to prove the projection matches its source. It runs per open Case for `reproject-open-cases`, which a Role grant or revocation, a Member's arrival or removal, or archiving a `text` Attribute enqueues; for each open Case that names a Party whose External Participant (2) was invited or disabled; and for the open Cases of the Records that reference a changed Record. `update-record`, a soft write, holds no Case lock: it enqueues one `reevaluate-case` per Case of the Record, ended ones included, and answers before any Case changes. A `migrate-case` that writes no entry, a deadline's escalation job, and a re-evaluation that changes nothing but the Party a `partyAttribute` policy reads repair in place. `cases.title` is derived from the Record's current values by the display-name rule: the value of the first `text` or `record_reference` Attribute of its Object, in creation order, that holds one, a reference reading as the display name of the Record it names, one hop, so a reference to a Record whose own name is a reference reads as the Case's label. The start writes it; `reevaluate-case` retitles its Case first, under the Case's row lock, ended or not; every repair retitles its Case, so the open Cases of the Records that reference a changed Record follow it; and migration 0021 wrote it for every earlier Case.
