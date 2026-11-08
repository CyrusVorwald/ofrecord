import type { PolicyClass } from "./policies.ts";

/**
 * What `ofrecord_app` may do to each table (docs/data-model.md, "Grants for the application role")
 * and which row-level policy class each table carries; policies.ts states each class's SQL and
 * renders both into the statements a custom migration pastes
 * (`pnpm --filter @ofrecord/db render <table>...`). catalog.test.ts asserts the database equals
 * that rendering for every table.
 */

export interface TableGrant {
  policy: PolicyClass;
  /**
   * The columns `ofrecord_app` may update: exactly those the service writes, so identity, tenancy,
   * authorship, and parent keys stay as inserted. None, and no delete: append-only, which a
   * `guard_append_only` trigger holds for every role but the records role, the owner included.
   */
  update: readonly string[];
  delete: boolean;
  /**
   * Present: a `guard_frozen_columns` trigger refuses a change to any other column, whatever the
   * role, the owner included. Lists the columns the owner writes besides `update`.
   */
  freeze?: readonly string[];
  /**
   * Present: a `guard_set_once` trigger refuses a change to any of these columns once it holds a
   * value, whatever the role, the owner included: a revocation, an end, or a link set once and kept.
   * A column still null may be set; one set is never changed or cleared.
   */
  setOnce?: readonly string[];
}

export const tableGrants = {
  /** Its name, renamed by whoever manages the Organization (wave 7, SA-8; policies.ts). */
  organizations: { policy: "self", update: ["name", "short_name"], delete: false },
  /** Read in every visible Organization, written in the home one only (policies.ts). */
  organization_settings: {
    policy: "organization",
    update: [
      "checks_ceiling",
      "profile_ceiling_seen",
      "calendar_time_zone",
      "calendar_working_days",
      "calendar_holidays",
      "calendar_closed_days",
      "reminder_first_after_days",
      "reminder_every_days",
      "reminder_warn_before_days",
      "reminder_max",
      "meeting_capture",
      "meeting_ai",
      "meeting_capture_rules",
      "meeting_notice_text",
      "meeting_acknowledgement",
      "assistant_enabled",
      "calendar_reading",
      "teams_tenant_id",
      "teams_tenant_claimed_at",
      "teams_tenant_claimed_by_actor_id",
      "teams_tenant_state_nonce",
      "case_mailbox",
      "default_home_view",
      "default_home_view_target_id",
      "join_role_id",
    ],
    delete: false,
  },
  projects: {
    policy: "home",
    update: ["next_case_number", "name", "archived_at"],
    delete: false,
  },
  /** `disabled_at` of an External Participant (2), whom disabling stops and inviting again brings back. */
  /** `display_name`: a Member renames their own Actor (wave 7, SA-13). */
  actors: { policy: "actors", update: ["disabled_at", "display_name"], delete: false },
  members: {
    policy: "home",
    update: [
      "idp_issuer",
      "idp_subject",
      "status",
      "time_zone",
      "home_view",
      "home_view_target_id",
      "work_seen_at",
      "single_key_shortcuts",
      "time_format",
      "theme",
      "time_zone_chosen",
    ],
    delete: false,
  },
  /**
   * An External Participant's Party (2), inserted once and never changed, and their address, which
   * correcting it after a delivery failure changes (wave 5).
   */
  external_participants: { policy: "home", update: ["email"], delete: false },
  /**
   * A Role's permissions, changed by whoever manages the Organization, and by trigger only those
   * an administrator may switch (`project.export`), never Admin's (owner, 27 October).
   */
  roles: { policy: "organization", update: ["permissions"], delete: false },
  /** Added, verified, and removed by whoever manages the Organization (owner, 22 October). */
  join_domains: { policy: "home", update: ["verified_by", "verified_at"], delete: true },
  /** `revoked_at` once, from null, by trigger: a grant is revoked and never restored. */
  role_grants: {
    policy: "home",
    update: ["revoked_at"],
    delete: false,
    freeze: [],
    setOnce: ["revoked_at"],
  },
  /** The Check Actor's grant in a Project (A); `revoked_at` once, from null, as a Role grant. */
  actor_grants: {
    policy: "home",
    update: ["revoked_at"],
    delete: false,
    freeze: [],
    setOnce: ["revoked_at"],
  },
  /** A naming choice is closed once, when the next is made, and otherwise kept (wave 7, db D-4). */
  object_namings: {
    policy: "nullable_project",
    update: ["active_until"],
    delete: false,
    setOnce: ["active_until"],
  },
  /** An archive's period is closed by its restore, once, and otherwise kept (final review M1). */
  attribute_archive_periods: {
    policy: "nullable_project",
    update: ["archived_until"],
    delete: false,
  },
  objects: {
    policy: "nullable_project",
    update: ["name", "plural_name"],
    delete: false,
  },
  attributes: {
    policy: "nullable_project",
    update: ["name", "is_required", "is_unique", "default_value", "config", "archived_at"],
    delete: false,
  },
  /**
   * A Record is locked `FOR UPDATE` and `FOR SHARE`, which needs UPDATE on one column; the trigger
   * sets `updated_at` whatever is written. `archived_at` is set only by an import's Undo (wave 7,
   * OR-7), on a record an import created, and never cleared: a trigger holds both (S9).
   */
  records: { policy: "nullable_project", update: ["updated_at", "archived_at"], delete: false },
  attribute_values: {
    policy: "nullable_project",
    update: ["active_until"],
    delete: false,
    // The uniqueness trigger on attributes writes it as the owner.
    freeze: ["enforced_unique"],
  },
  /**
   * A spreadsheet's import (wave 7, OR-7): mapped and reviewed while a draft, then applied and
   * undone; an applied one is kept, its rows emptied once its Undo is over, so who imported what
   * stays, and a draft untouched for 30 days goes.
   */
  import_jobs: {
    policy: "nullable_project",
    update: [
      "rows",
      "mapping",
      "overrides",
      "on_match",
      "plan_version",
      "discarded_at",
      "discarded_by_actor_id",
      "applying_at",
      "apply_error",
      "undoing_at",
      "undo_error",
      "outcome",
      "status",
      "applied_by_actor_id",
      "applied_at",
      "undo_until",
      "undone_by_actor_id",
      "undone_at",
      "updated_at",
    ],
    // The worker deletes a draft untouched for 30 days (S7).
    delete: true,
  },
  /** Renamed and archived by whoever saves its versions (wave 7, AU-4). */
  processes: {
    policy: "project",
    update: ["current_version_id", "name", "archived_at", "archived_by_actor_id"],
    delete: false,
  },
  process_versions: { policy: "project", update: [], delete: false },
  cases: {
    policy: "project",
    // `version` is written only by the case_history numbering trigger, which runs as the owner;
    // `title` is the Record's display name, kept by `insertCase` and `afterRecordChange`.
    // `calendar` is moved to the Organization's only by recomputing open deadlines (wave 4).
    // `stage_ids` is the evaluation's active Stages, kept with each entry and by a repair.
    update: ["process_version_id", "final_state", "ended_at", "title", "calendar", "stage_ids"],
    delete: false,
  },
  case_participants: { policy: "home", update: [], delete: false },
  case_requirements: {
    policy: "case",
    update: [
      "kind",
      "enforcement",
      "status",
      "awaiting_reconfirmation",
      "origin",
      "spec",
      "opened_at",
      "due_at",
      "paused_at",
      "closed_by_history_id",
      // Its name and whether no one can act on it, as the evaluation reads them (wave 7).
      "name",
      "no_one_able_since",
      "no_one_able_cause",
    ],
    delete: false,
  },
  assignments: {
    policy: "case",
    update: [
      "assignee_role",
      "barred_actor_ids",
      "status",
      "completed_by_history_id",
      "closed_at",
      "due_at",
      "reminders_sent",
      "reminders_max",
      "reminded_at",
    ],
    delete: false,
  },
  document_types: { policy: "organization_definition", update: ["outside"], delete: false },
  documents: {
    policy: "nullable_project",
    update: ["name", "current_version_id", "archived_at"],
    delete: false,
  },
  document_versions: {
    policy: "nullable_project",
    update: ["status", "failure_reason", "source_changed_at", "ready_at"],
    delete: false,
    freeze: [],
  },
  renditions: { policy: "nullable_project", update: [], delete: false },
  files: { policy: "files", update: [], delete: false },
  pending_uploads: {
    policy: "creator_or_worker",
    // Read once (`read-upload`), and an intake upload's expiry moved by its kept draft (wave 7).
    update: ["confirmed_at", "expires_at", "sha256", "read_size", "read_text", "read_at"],
    delete: true,
    freeze: [],
  },
  forms: {
    policy: "nullable_project",
    update: ["current_version_id", "name", "archived_at", "archived_by_actor_id"],
    delete: false,
  },
  form_versions: { policy: "nullable_project", update: [], delete: false },
  form_responses: { policy: "project", update: [], delete: false },
  evidence: { policy: "case", update: [], delete: false },
  policies: {
    policy: "nullable_project",
    update: ["current_version_id", "name", "archived_at", "archived_by_actor_id"],
    delete: false,
  },
  policy_versions: { policy: "nullable_project", update: [], delete: false },
  case_history: { policy: "case", update: [], delete: false },
  /** A person's own unsent words; written, read, and deleted by them alone, purged by the worker. */
  unsent_texts: { policy: "home", update: ["body", "client_at"], delete: true },
  /** Append-only: a notice that did not reach its person, read as its Case. */
  delivery_failures: { policy: "case", update: [], delete: false },
  /** A participant's access code (wave 7): its tries and lock counted, replaced by a new code, never deleted. */
  access_codes: {
    policy: "case",
    update: ["failed_attempts", "locked_at", "replaced_at"],
    delete: false,
    // Every other column holds; the guard in its migration keeps the three moving one way.
    freeze: [],
  },
  decisions: { policy: "case", update: ["superseded_by_history_id"], delete: false, freeze: [] },
  /** `case_id` once, from null, by trigger: a run joins its Case and changes nothing else (A). */
  check_runs: { policy: "project", update: ["case_id"], delete: false, freeze: [] },
  /** An Actor's own allowance of Check runs: what a request takes, and when it last refilled. */
  check_run_allowances: { policy: "home", update: ["tokens", "refilled_at"], delete: false },
  audit_packages: {
    policy: "case",
    update: [
      "status",
      "failure_reason",
      "file_id",
      "package_hash",
      "manifest_hash",
      "generator_version",
      "generated_at",
      "case_numbers",
      "signing_key_id",
      "timestamped_at",
      "timestamp_authority",
    ],
    delete: false,
    freeze: [],
  },
  audit_package_cases: { policy: "project", update: [], delete: false },
  /** A package's archive timestamps, appended by its renewal job; never changed (wave 5 fix phase). */
  audit_package_renewals: { policy: "project", update: [], delete: false },
  /** `revoked_at` once, from null, by trigger: a delegation is revoked and never restored (2). */
  delegations: {
    policy: "project",
    update: ["revoked_at"],
    delete: false,
    freeze: [],
    setOnce: ["revoked_at"],
  },
  /** A Project's single audit watch (2): its Process and `starts_cases` change; deleting it turns it off. */
  project_audit_watches: {
    policy: "project",
    update: ["process_id", "starts_cases"],
    delete: true,
  },
  /** `deleted_at` and `deleted_by_actor_id` once, together, by trigger: a comment is deleted and never edited. */
  comments: {
    policy: "nullable_project",
    update: ["deleted_at", "deleted_by_actor_id"],
    delete: false,
    freeze: [],
  },
  comment_versions: { policy: "nullable_project", update: [], delete: false },
  /** Append-only: a thread's state is its newest row (wave 7, CMP-6). */
  comment_resolutions: { policy: "nullable_project", update: [], delete: false },
  /** `read_through`, forward only by trigger: how far a Member has read a Case's comments. */
  case_reads: { policy: "home", update: ["read_through"], delete: false },
  /**
   * A Member reads, marks Done, and snoozes an inbox group; the resurface job, as the System Actor,
   * stamps `unsnoozed_at` (docs/data-model.md, Collaboration).
   */
  inbox_states: {
    policy: "home",
    update: [
      "read_through",
      "done_through",
      "snoozed_until",
      "snoozed_at",
      "unsnoozed_at",
      "marked_unread_at",
    ],
    delete: false,
  },
  /** `following`: a Member follows or unfollows a Case (docs/data-model.md, Collaboration). */
  case_follows: { policy: "home", update: ["following"], delete: false },
  /** `remind_at`: a Member moves their reminder about a Case; removing it, or its time coming, deletes it (wave 7, IW-7). */
  case_reminders: { policy: "home", update: ["remind_at"], delete: true },
  /** `mode`: a Member changes how they hear of one kind of notice (docs/data-model.md, Collaboration). */
  notification_preferences: { policy: "home", update: ["mode"], delete: false },
  /** `display`, `insight`: a reader changes their own display of a list; Reset deletes it (wave 6). */
  view_preferences: { policy: "home", update: ["display", "filter", "insight"], delete: true },
  /** `position`: a pinned View's tab moves; unpinning deletes it (wave 6). */
  view_tabs: { policy: "project", update: ["position"], delete: true },
  /** `position`, `folder`: a favorite moves, or is filed in a folder or out of one (wave 6). */
  view_favorites: { policy: "home", update: ["position", "folder"], delete: true },
  /** `status_changes`: a reader also hears of a matching Case's state changing, or no longer (wave 6). */
  view_subscriptions: { policy: "home", update: ["status_changes"], delete: true },
  views: {
    policy: "views",
    update: ["name", "process_id", "definition", "definition_schema_version", "is_shared"],
    delete: true,
  },
  magic_links: {
    policy: "project",
    update: ["used_at", "revoked_at", "opened_at"],
    delete: true,
    freeze: [],
    setOnce: ["used_at", "revoked_at", "opened_at"],
  },
  notifications: {
    policy: "nullable_project",
    update: [
      "sent_at",
      "dropped_at",
      "drop_reason",
      "provider_message_id",
      "sealed_message",
      "subject",
    ],
    delete: false,
    freeze: [],
  },
  sessions: {
    policy: "home",
    update: ["last_seen_at", "revoked_at"],
    delete: true,
    freeze: [],
    setOnce: ["revoked_at"],
  },
  audit_events: { policy: "organization", update: [], delete: false },
  events: { policy: "nullable_project", update: [], delete: false },
  jobs: {
    policy: "jobs",
    update: ["run_at", "locked_at", "locked_by", "attempts", "last_error", "completed_at", "key"],
    delete: true,
    freeze: [],
  },
  /**
   * A chat identity (ADR 0014): its conversation and names as the platform last said them, its
   * basis when a connected account is later matched by an Entra sign-in, and `revoked_at` when the
   * person disconnects it or is removed.
   */
  chat_identities: {
    policy: "home",
    update: [
      "app_user_id",
      "display_name",
      "basis",
      "service_url",
      "conversation_id",
      "revoked_at",
    ],
    delete: false,
    setOnce: ["revoked_at"],
  },
  /**
   * A workspace the app was added to (ADR 0014): its name and scopes as a later add says them, its
   * token cleared once ended at the platform, and its removal.
   */
  chat_workspaces: {
    policy: "home",
    update: ["name", "scopes", "token_sealed", "state_nonce", "revoked_at", "revoked_by_actor_id"],
    delete: false,
    setOnce: ["revoked_at", "revoked_by_actor_id"],
  },
  /** A card's copy: written by the System Actor as a press, a decision, and each rewrite move it. */
  chat_cards: {
    policy: "case",
    update: [
      "state",
      "line",
      "shown_version",
      "evidence_ids",
      "service_url",
      "conversation_id",
      "message_id",
      "revision",
      "rendered_revision",
    ],
    delete: false,
  },
  /** Each press of a decision button, once; append-only. */
  chat_interactions: { policy: "case", update: [], delete: false },
  /** Revoked once and never restored; allowing the client again adds a row. */
  oauth_clients: {
    policy: "home",
    update: ["revoked_at", "revoked_by_actor_id"],
    delete: false,
    setOnce: ["revoked_at", "revoked_by_actor_id"],
  },
  /**
   * A connection's code is used once and its tokens rotate, each rotation keeping its 30 seconds of
   * grace, which the worker clears once past; revoked once and never restored.
   */
  oauth_grants: {
    policy: "home",
    update: [
      "code_used_at",
      "access_hash",
      "access_expires_at",
      "refresh_hash",
      "refresh_expires_at",
      "grace_hash",
      "grace_answer",
      "grace_until",
      "revoked_at",
    ],
    delete: false,
    setOnce: ["code_used_at", "revoked_at"],
  },
  /** The refresh tokens a connection replaced, kept so any one coming back ends it; append-only. */
  oauth_retired_tokens: { policy: "home", update: [], delete: false },
  /**
   * An installed App (ADR 0014): a version applied or approved, its Projects and ticked Scopes
   * changed, and uninstalled once; the row is kept.
   */
  installations: {
    policy: "home",
    update: [
      "name",
      "public_key",
      "api_version",
      "version",
      "manifest",
      "sensitive",
      "project_ids",
      "pending_manifest",
      "pending_at",
      "approved_by_actor_id",
      "approved_at",
      "uninstalled_at",
      "uninstalled_by_actor_id",
      "secret_hash",
    ],
    delete: false,
    setOnce: ["uninstalled_at", "uninstalled_by_actor_id"],
  },
  /** An Installation's access token, revoked once when the Installation ends. */
  /** An expired token is purged by the worker a month on (static review B17). */
  installation_tokens: {
    policy: "home",
    update: ["revoked_at", "last_used_at"],
    delete: true,
    setOnce: ["revoked_at"],
  },
  /** A signing secret, given an expiry once when a newer one replaces it. */
  signing_secrets: { policy: "home", update: ["expires_at"], delete: false },
  /** A webhook's address, events, and standing change, and its cursor moves; deleting keeps the row. */
  webhooks: {
    policy: "home",
    update: [
      "url",
      "description",
      "events",
      "status",
      "disabled_reason",
      "disabled_at",
      "cursor",
      "deleted_at",
      "deleted_by_actor_id",
    ],
    delete: false,
    setOnce: ["deleted_at", "deleted_by_actor_id"],
  },
  /** A Case's callback (ADR 0014, section 3): its cursor moves, and it ends once. */
  case_callbacks: {
    policy: "case",
    update: ["cursor", "ended_at", "end_reason", "url_sealed"],
    delete: false,
  },
  /**
   * One message's standing; each try at it is `webhook_delivery_attempts`. The worker deletes one
   * settled 30 days ago, with its tries (the delivery log's retention, owner 2026-10-14).
   */
  webhook_deliveries: {
    policy: "home",
    update: ["status", "attempts", "next_attempt_at", "delivered_at"],
    delete: true,
  },
  /**
   * Each try at a delivery, as its log shows it: never changed, and deleted only by the worker,
   * 30 days after the try, with its delivery.
   */
  webhook_delivery_attempts: { policy: "home", update: [], delete: true },
  /**
   * An address's delivery state (wave 5): set again by each failure the provider reports, cleared
   * when a notice is sent again; never deleted.
   */
  email_addresses: {
    policy: "home",
    update: [
      "state",
      "failed_at",
      "notification_id",
      "permanent",
      "transient_failures",
      "cleared_at",
      "cleared_by_actor_id",
    ],
    delete: false,
  },
  /**
   * A Draft is its owner's (ADR 0013, section 4): its input, hash, and provenance of origin are
   * frozen; the person's edits, the base they reviewed at, and its fate change.
   */
  drafts: {
    policy: "home",
    update: [
      "amended_input",
      "provenance",
      "base_version",
      "status",
      "discard_reason",
      "resolved_at",
      "resolved_by_actor_id",
      "sent_channel",
      "result",
    ],
    delete: false,
    freeze: [],
  },
  /** What happened to a Draft; append-only. */
  draft_events: { policy: "home", update: [], delete: false },
  /** What became of a Draft on a Case, without its text, read as the Case; append-only (wave 6). */
  draft_outcomes: { policy: "case", update: [], delete: false },
  /** A reading that left the screen, kept to be replayed; append-only (wave 6, slice V2). */
  query_runs: { policy: "project", update: [], delete: false },
  /** The assistant's conversation (wave 6): its title and when it last moved change. */
  conversations: { policy: "home", update: ["title", "updated_at"], delete: false },
  /**
   * A case brief the assistant made for one person (wave 6, slice E): its run's columns change while
   * it is drafting, and none once it is ready or failed (`case_briefs_lifecycle`, quality F-7).
   */
  case_briefs: {
    policy: "home",
    update: [
      "status",
      "draft_id",
      "follow_up_draft_ids",
      "basis",
      "basis_hash",
      "coverage",
      "read_outside_text",
      "dropped_lines",
      "adapter",
      "model_name",
      "model_version",
      "made_at",
    ],
    delete: false,
    freeze: [],
  },
  /**
   * A conversation's turns: an answer's columns change while it runs, and none once it ended
   * (`conversation_turns_lifecycle`, quality F-1).
   */
  conversation_turns: {
    policy: "home",
    update: [
      "status",
      "text",
      "citations",
      "coverage",
      "work_log",
      "drafts",
      "read_outside_text",
      "adapter",
      "model_name",
      "model_version",
      "usage",
    ],
    delete: false,
    freeze: [],
  },
  /** A rule's versions; saving or removing one adds a version, so the table is append-only. */
  permission_rules: { policy: "home", update: [], delete: false },
  /** A layer's mode for a channel kind: changed in place, cleared by deleting it. */
  permission_modes: { policy: "home", update: ["modes"], delete: true },
  /** The first open of an Assignment or a cited Version, once per person; append-only. */
  case_opens: { policy: "case", update: [], delete: false },
  /** When an Assignment's notice went out, written by triggers as the System Actor; append-only. */
  assignment_notices: { policy: "case", update: [], delete: false },
  /**
   * A page (ADR 0016, section 4): its head, the one writer's place, its Document, its title, and
   * its archiving change; its kind, Case, and Outline never do.
   */
  pages: {
    policy: "case",
    update: [
      "title",
      "head_revision_id",
      "writer_actor_id",
      "writer_until",
      "ready_to_freeze_at",
      "document_id",
      "archived_at",
    ],
    delete: false,
    freeze: [],
    // A frozen page's Document is what the record cites, so it is never replaced or cleared.
    setOnce: ["document_id"],
  },
  /**
   * A Meeting (wave 6; ADR 0018): its time and title, its platform's state, and its capture's state
   * change; read by those who read every Case it is about (policies.ts).
   */
  meetings: {
    policy: "project",
    update: [
      "title",
      "source",
      "starts_at",
      "ends_at",
      "platform_meeting",
      "platform_state",
      "capture_state",
      "capture_settings",
      "capture_actor_id",
      "capture_degraded_at",
      "minutes_sent_at",
      "archived_at",
    ],
    delete: false,
    freeze: [],
  },
  /** Every revision of a page; append-only, so the hash chain cannot be rewritten. */
  page_revisions: { policy: "case", update: [], delete: false },
  /** A reference is written with its text and never changed (ADR 0016, section 2). */
  text_references: { policy: "nullable_project", update: [], delete: false },
  /**
   * A context item (wave 6, slice K1; ADR 0014, section 7): a refresh changes its words, link, time,
   * and whether it is gone, and raises its outside mark when a newer reply came from outside (it is
   * never lowered); its app, kind, id, and author never change.
   */
  context_items: {
    policy: "project",
    update: [
      "outside",
      "url",
      "title",
      "excerpt",
      "body",
      "content_hash",
      "occurred_at",
      "visibility",
      "source_account",
      "fetched_at",
      "gone_at",
    ],
    delete: false,
    freeze: [],
  },
  /** A context item's tie to a Case: raised, confirmed, unlinked, or revived; never deleted. */
  context_links: {
    policy: "project",
    update: [
      "linked_by",
      "rule",
      "linked_by_actor_id",
      "linked_at",
      "confirmed_at",
      "unlinked_at",
      "unlinked_by_actor_id",
    ],
    delete: false,
    freeze: [],
  },
  /** The Cases a Meeting is about; append-only. */
  meeting_cases: { policy: "project", update: [], delete: false },
  /** Only whether and when an attendee attended changes. */
  meeting_attendees: {
    policy: "project",
    update: ["attended", "joined_at", "left_at"],
    delete: false,
    freeze: [],
  },
  /** Each layer of notice and consent as it happened; append-only. */
  meeting_consent_events: { policy: "project", update: [], delete: false },
  /**
   * Final segments, insert-only for the application role; the redaction and disposal functions
   * (wave 6, slice F) alone clear `text` and set `redacted_at`, and delete, as the records role
   * (`recordsAccess` in policies.ts).
   */
  transcript_segments: {
    policy: "project",
    update: [],
    delete: false,
    freeze: ["text", "redacted_at"],
  },
  /**
   * Your notes (ADR 0018, section 4): their writer's alone; the document and its save instant
   * change, the Version they were added as and their deletion are set once.
   */
  personal_notes: {
    policy: "project",
    update: ["content", "client_at", "added_document_version_id", "deleted_at"],
    delete: false,
    freeze: [],
  },
  /** A platform's own AI summary as fetched; append-only, a newer fetch a new row. */
  platform_summaries: { policy: "project", update: [], delete: false },
  /** A person's own calendar: its token and scopes as a reconnect says them, and its removal. */
  account_connections: {
    policy: "home",
    update: ["account", "token_sealed", "scopes", "revoked_at"],
    delete: false,
    setOnce: ["revoked_at"],
  },
  /** A Graph subscription: its renewals and its end. */
  platform_subscriptions: {
    policy: "project",
    update: ["expires_at", "renewed_at", "ended_at"],
    delete: false,
    freeze: [],
  },
  /**
   * Legal holds (wave 6, slice F): placed by a records officer, released and reactivated, its 30
   * days of protection after release ended early; the scope is fixed.
   */
  legal_holds: {
    policy: "home",
    update: [
      "released_at",
      "released_by_actor_id",
      "protection_ended_at",
      "protection_ended_by_actor_id",
    ],
    delete: false,
    freeze: [],
  },
  /**
   * An export of the organization or its audit log (wave 7): asked for under the requester's
   * session, then built, readied, failed, or expired by the worker; never deleted.
   */
  exports: {
    policy: "home",
    update: [
      "status",
      "failure_reason",
      "counts",
      "left_out",
      "file_id",
      "sha256",
      "size_bytes",
      "ready_at",
      "expires_at",
      "filename",
      "read_scope",
    ],
    delete: false,
    freeze: [],
  },
  /** An export under a hold, written by the owner's function; its file set once after. */
  hold_exports: { policy: "home", update: ["file_id"], delete: false, freeze: [] },
  /** What the disposal job removed; append-only, written by the owner's function. */
  disposals: { policy: "home", update: [], delete: false },
  /** Earlier words a hold kept; append-only, written and read by the owner's functions alone. */
  held_copies: { policy: "home", update: [], delete: false },
  idempotency_keys: {
    policy: "home",
    update: ["state", "status", "response", "sync_id"],
    delete: true,
    freeze: [],
  },
} as const satisfies Record<string, TableGrant>;

export type TableName = keyof typeof tableGrants;
export const tableNames = Object.keys(tableGrants) as TableName[];
