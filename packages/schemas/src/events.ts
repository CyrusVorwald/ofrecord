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
  "assignment.created",
  "assignment.reassigned",
  "assignment.closed",
  "assignment.overdue",
  "assignment.snoozed",
  "document_version.ready",
  "document_version.failed",
  "document_version.stale",
  "evidence.added",
  "record.updated",
  "comment.created",
  "comment.updated",
  "comment.deleted",
  "definition.changed",
  "audit_package.generated",
  "audit_package.failed",
  "check_run.completed",
  "member.changed",
  "role_grant.changed",
  "delegation.changed",
  "project.changed",
  "organization.changed",
] as const;
export type EventType = (typeof eventTypes)[number];

/**
 * One message on the stream: the `events` row it announces, with no event name, or a heartbeat,
 * which names nothing. `project_id` is null for an Organization-level subject.
 */
export type EventMessage =
  | {
      id: string;
      type: EventType;
      subject_id: string;
      project_id: string | null;
      case_id: string | null;
      occurred_at: string;
      payload: Record<string, unknown>;
    }
  | { type: "heartbeat"; occurred_at: string };
