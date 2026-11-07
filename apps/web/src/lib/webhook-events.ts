import { type EventType, eventTypes } from "@ofrecord/schemas/events";

/**
 * An event a webhook may ask for: every event but a Draft's and a person's own preferences, which
 * are theirs alone, and a meeting's, whose words are its attendees' (wave 6).
 */
export type WebhookEvent = Exclude<
  EventType,
  | "draft.changed"
  | "meeting.changed"
  | "transcript.changed"
  | "context.changed"
  | "preferences.changed"
>;

const privateEvents: readonly EventType[] = [
  "draft.changed",
  "meeting.changed",
  "transcript.changed",
  "context.changed",
  "preferences.changed",
];

/** Every event a webhook may ask for, in the order the stream lists them. */
export const webhookEventTypes = eventTypes.filter(
  (type): type is WebhookEvent => !privateEvents.includes(type),
);

/** One group of events under a plain name, as GitHub groups a webhook's events. */
export interface WebhookEventGroup {
  name: string;
  events: { type: WebhookEvent; label: string }[];
}

type Labelled = Record<WebhookEvent, string>;

const labels: Labelled = {
  "case.command_applied": "Something was recorded on a case",
  "case.requirement_changed": "A step changed",
  "case.stage_changed": "The stage changed",
  "case.milestone_reached": "A milestone was reached",
  "case.milestone_lost": "A milestone was lost",
  "case.ended": "A case ended",
  "case.reopened": "A case was reopened",
  "case.updated": "A case was edited",
  "case.requirement_no_one_able": "No one can act on a step, or someone can again",
  "assignment.created": "An assignment was made",
  "assignment.reassigned": "An assignment was reassigned",
  "assignment.closed": "An assignment closed",
  "assignment.overdue": "An assignment is overdue",
  "assignment.reminded": "An assignment was reminded",
  "notice.bounced": "A notice bounced",
  "notice.blocked": "A notice was blocked",
  "notice.complained": "A notice was marked as spam",
  "notice.unopened": "A notice stayed unopened",
  "document_version.ready": "A document version is ready",
  "document_version.failed": "A document version failed",
  "document_version.stale": "A document version went stale",
  "evidence.added": "Evidence was added",
  "document.created": "A document was made",
  "document.updated": "A document was edited",
  "document.archived": "A document was archived",
  "record.created": "A record was made",
  "record.updated": "A record was edited",
  "record.archived": "A record was archived",
  "comment.created": "A comment was written",
  "comment.updated": "A comment was edited",
  "comment.deleted": "A comment was deleted",
  "comment.resolved": "A comment thread was resolved",
  "comment.unresolved": "A comment thread was reopened",
  "view.created": "A view was made",
  "view.updated": "A view was edited",
  "view.deleted": "A view was deleted",
  "definition.changed": "A definition changed",
  "audit_package.generated": "An audit package was made",
  "audit_package.failed": "An audit package failed",
  "audit_package.renewed": "An audit package's timestamp was renewed",
  "check_run.completed": "A check finished",
  "member.changed": "A member changed",
  "role_grant.changed": "A role grant changed",
  "role.changed": "A role changed",
  "delegation.changed": "A delegation changed",
  "project.changed": "A project changed",
  "organization.changed": "The organization changed",
  "installation.changed": "An app was installed or changed",
  "webhook.changed": "A webhook changed",
  "notification.created": "A notification was made",
  "inbox_state.changed": "An inbox changed",
  "page.changed": "A page changed",
};

const groups: [string, WebhookEvent[]][] = [
  [
    "Cases",
    [
      "case.command_applied",
      "case.requirement_changed",
      "case.stage_changed",
      "case.milestone_reached",
      "case.milestone_lost",
      "case.ended",
      "case.reopened",
      "case.updated",
      "case.requirement_no_one_able",
    ],
  ],
  [
    "Assignments",
    [
      "assignment.created",
      "assignment.reassigned",
      "assignment.closed",
      "assignment.overdue",
      "assignment.reminded",
    ],
  ],
  ["Notices", ["notice.bounced", "notice.blocked", "notice.complained", "notice.unopened"]],
  [
    "Documents and evidence",
    [
      "document_version.ready",
      "document_version.failed",
      "document_version.stale",
      "evidence.added",
      "document.created",
      "document.updated",
      "document.archived",
    ],
  ],
  ["Records", ["record.created", "record.updated", "record.archived"]],
  [
    "Comments",
    [
      "comment.created",
      "comment.updated",
      "comment.deleted",
      "comment.resolved",
      "comment.unresolved",
    ],
  ],
  ["Pages", ["page.changed"]],
  ["Views", ["view.created", "view.updated", "view.deleted"]],
  [
    "Audit and checks",
    [
      "audit_package.generated",
      "audit_package.failed",
      "audit_package.renewed",
      "check_run.completed",
    ],
  ],
  [
    "Settings and people",
    [
      "definition.changed",
      "member.changed",
      "role_grant.changed",
      "role.changed",
      "delegation.changed",
      "project.changed",
      "organization.changed",
      "installation.changed",
      "webhook.changed",
    ],
  ],
  ["Inbox", ["notification.created", "inbox_state.changed"]],
];

/** The events a webhook may ask for, in plain-named groups; each is in exactly one. */
export const webhookEventGroups: WebhookEventGroup[] = groups.map(([name, types]) => ({
  name,
  events: types.map((type) => ({ type, label: labels[type] })),
}));

/** An event's plain name, or its id when it has none. */
export const webhookEventLabel = (type: string): string =>
  (labels as Record<string, string>)[type] ?? type;
