/**
 * The event types the stream announces (docs/api-surface.md, Events), a closed list: the service
 * writes only these, and the web app maps each to the reads it makes stale.
 */
export const eventTypes = [
  "case.command_applied",
  "case.requirement_changed",
  "case.stage_changed",
  "case.milestone_reached",
  "case.milestone_lost",
  "case.ended",
  "case.reopened",
  "case.updated",
  // Whether no one can act on an open requirement, each time that changes (wave 7, CL-1).
  "case.requirement_no_one_able",
  "assignment.created",
  "assignment.reassigned",
  "assignment.closed",
  "assignment.overdue",
  "assignment.reminded",
  "notice.bounced",
  "notice.blocked",
  "notice.complained",
  "notice.unopened",
  "document_version.ready",
  "document_version.failed",
  "document_version.stale",
  "evidence.added",
  "document.created",
  "document.updated",
  "document.archived",
  "record.created",
  "record.updated",
  "record.archived",
  "comment.created",
  "comment.updated",
  "comment.deleted",
  "comment.resolved",
  "comment.unresolved",
  "view.created",
  "view.updated",
  "view.deleted",
  "definition.changed",
  "audit_package.generated",
  "audit_package.failed",
  // A package's archive timestamp was renewed, its newest renewed copy stored (wave 5, PAdES B-LTA).
  "audit_package.renewed",
  "check_run.completed",
  "member.changed",
  "role_grant.changed",
  // A Role's permissions changed (`update-role`): every holder's session reads again; it names the
  // Role alone. Not the audit kind `role.changed`, which is a grant moved to another Role.
  "role.changed",
  "delegation.changed",
  "project.changed",
  "organization.changed",
  "installation.changed",
  "webhook.changed",
  "notification.created",
  "inbox_state.changed",
  // A person's own theme, time format, single-key shortcuts, home view or chosen time zone changed:
  // read by that person alone, so their other tabs and devices read their session again; never a
  // webhook's.
  "preferences.changed",
  // A Draft was made, edited, reviewed again, sent, discarded, or superseded: read only by its
  // owner, as the Draft is, so their open pages and palette read it again (wave 5, parity P-A1).
  "draft.changed",
  // A page was started, saved, restored, frozen, or its writer's place moved: read as its Case
  // (ADR 0016, section 4), so its open pages read it again.
  "page.changed",
  // A Meeting's capture, attendees, or consent changed, read by those who read it; a batch of its
  // final segments was written, read by its Member attendees alone (wave 6; ADR 0018). Neither
  // reaches a webhook: a meeting's words are its attendees'.
  "meeting.changed",
  "transcript.changed",
  // An item was linked to a Case, suggested for it, confirmed, unlinked, or dismissed (wave 6, slice
  // K1): read as its Case, so every viewer of the Case's Context tab reads it again. It names ids
  // and the change, never the item's words, and reaches no webhook: a thread's text is its apps'.
  "context.changed",
  // A background job ended (quality web-5b, A-5): a page that waits on one reads it again on its
  // event, so nothing polls. Each is read as its subject's own row is, and none reaches a webhook.
  // A case brief's job for one person ended, in any state: read by that person alone, as their
  // briefs are; it names the Case, and its payload the person and the meeting it was drafted from.
  "brief.changed",
  // An export was asked for, or its status moved to an end (ready, failed, expired): read by its
  // requester and an auditor, as the export is.
  "export.changed",
  // An import's draft was started, set aside or brought back, or its apply or undo ended, in any
  // state: read by whoever reads the import.
  "import.changed",
] as const;
export type EventType = (typeof eventTypes)[number];

/**
 * The events that never leave OfRecord, so no webhook may ask for one and "All events" sends none:
 * a person's own Drafts, preferences and background jobs, a meeting's capture and words, and a
 * Case's linked context, whose text is its apps'. The webhook contract, its delivery, and the web
 * app's webhook form all read this one list.
 */
export const privateEventTypes = [
  "draft.changed",
  "preferences.changed",
  "meeting.changed",
  "transcript.changed",
  "context.changed",
  "brief.changed",
  "export.changed",
  "import.changed",
] as const satisfies readonly EventType[];
export type PrivateEventType = (typeof privateEventTypes)[number];

/**
 * One message on the stream: the `events` row it announces, with no event name, or a heartbeat,
 * which names nothing and carries the stream's cursor as its id. `project_id` is null for an Organization-level subject; `sync_id` is the
 * row's place in the change feed (ADR 0011), which the stream also sends as the message's id.
 */
export type EventMessage =
  | {
      id: string;
      sync_id: string;
      type: EventType;
      subject_id: string;
      project_id: string | null;
      case_id: string | null;
      occurred_at: string;
      payload: Record<string, unknown>;
    }
  | { type: "heartbeat"; occurred_at: string }
  /**
   * Sent with no id to its writer's own streams alone when their unsent words at a place change
   * (wave 4), so their other devices read the place again, as Slack's `draft_update` reaches the
   * writer's other clients. It carries no words, is no row of `events`, is kept nowhere, and never
   * moves the cursor.
   */
  /**
   * Sent with no id to the streams of those who may save a definition's versions when someone
   * starts or ends a draft of its next version, or keeps on a minute later (wave 7, AU-11): the
   * definition and the writer, never the words, kept nowhere and never replayed.
   */
  | {
      type: "version_draft.changed";
      kind: "process" | "form" | "policy";
      definition_id: string;
      actor_id: string;
      occurred_at: string;
    }
  | {
      type: "unsent_text.changed";
      case_id: string | null;
      record_id: string | null;
      /** A Process's intake form or its draft of a next version (wave 7). */
      process_id?: string | null;
      /** A Form's or a Policy's draft of its next version (wave 7, AU-11). */
      form_id?: string | null;
      policy_id?: string | null;
      /** An Object's New record (wave 7, OR-9). */
      object_id?: string | null;
      place: string;
      occurred_at: string;
    }
  /**
   * Sent with no id to a reader's own streams alone when their display or last filter of a list
   * changes (wave 6), so their other open pages read their preferences again, as Linear syncs a
   * reader's `ViewPreferences`. Kept nowhere, and never moves the cursor.
   */
  | {
      type: "view_preference.changed";
      project_id: string;
      view_key: string;
      occurred_at: string;
    }
  /**
   * Sent under the event name `reset` when a stream cannot resume from the cursor it was given
   * (ADR 0011): the client reads everything again, and the stream goes on from the newest event.
   */
  | { type: "reset"; occurred_at: string };
