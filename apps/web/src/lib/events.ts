import type { EventMessage, EventType } from "@ofrecord/schemas";
import type { InvalidateQueryFilters, QueryClient, QueryKey } from "@tanstack/react-query";
import { NO_ONE_VIEW } from "./case-list";
import { filters, type Key, type KeyFilters, keys } from "./keys";
import { replicaOf } from "./replica";
import { sessionOptions } from "./session";
import { deliveryFailingKey } from "./shown-views";
import { staleAfter } from "./stale-after";
import { auditPackage, packageList } from "./tables";
import { type UnsentSubject, unsentList } from "./unsent";
import { otherDrafts } from "./version-drafts";

type Event = Extract<EventMessage, { type: EventType }>;

/** The reads a definition's change makes stale, by its kind, in the Project it names. */
const byKind: Record<string, (project: Record<string, string>) => Key[]> = {
  // A template's row says whether it installed the process.
  // The processes of every Project, which a list across them offers, are one read of their own.
  process: (project) => [
    keys.lists("processes", project),
    keys.lists("organization-processes"),
    keys.lists("templates", project),
  ],
  // A form's versions are read under the forms; its fields are what the new case page asks.
  form: (project) => [keys.lists("forms"), keys.lists("processes", project)],
  // A policy's own read is under the policies too.
  policy: () => [keys.lists("policies")],
  // An object's tabs and the process editor's applicability picker read both.
  object: () => [keys.lists("objects"), keys.lists("attributes")],
  attribute: () => [keys.lists("objects"), keys.lists("attributes")],
};

/**
 * The reads each event makes stale, by the case and Project the message names. The client store
 * keeps the rows it replicates current from the delta (src/lib/replica.ts): a Project's case lists,
 * a record's cases, My work's assignments, the comments now, and the Views, so no event reads those
 * again; it reads a list again itself where only the server can say a row joined it.
 */
const stale: Record<EventType, (event: Event) => Key[]> = {
  "case.command_applied": caseChanged,
  "case.requirement_changed": caseChanged,
  "case.stage_changed": caseChanged,
  "case.milestone_reached": caseChanged,
  "case.milestone_lost": caseChanged,
  "case.ended": caseChanged,
  "case.reopened": caseChanged,
  // A case's row changed outside a command: its title, which the store gives My work's rows too,
  // or a repair.
  "case.updated": caseChanged,
  // Whether no one can act on a requirement changed (CL-1): the case's row, which the delta reads,
  // and whether its Project's No one can act View shows.
  "case.requirement_no_one_able": (event) => [
    ...caseChanged(event),
    keys.lists("view-shown", { ...ofProject(event), view: NO_ONE_VIEW }),
  ],
  "assignment.created": caseChanged,
  "assignment.reassigned": caseChanged,
  "assignment.closed": caseChanged,
  "assignment.overdue": caseChanged,
  "assignment.reminded": caseChanged,
  // A notice that did not reach its person: the case joins Delivery failed, and its acknowledgement
  // arrives as a command of its own.
  "notice.bounced": noticeFailed,
  "notice.blocked": noticeFailed,
  "notice.complained": noticeFailed,
  "notice.unopened": noticeFailed,
  // A version is read fresh whenever it is used, so its own events make nothing stale.
  "document_version.ready": () => [],
  "document_version.failed": () => [],
  "document_version.stale": ofCase,
  "evidence.added": ofCase,
  // No list reads documents; a document's name shows on the evidence of every case that cites it.
  "document.created": () => [],
  "document.updated": () => [keys.everyCase()],
  "document.archived": () => [keys.everyCase()],
  "record.created": () => [keys.lists("records")],
  // An import's Undo archives a record (wave 7): it leaves every list of records, and its own read.
  "record.archived": (event) => [
    keys.lists("records"),
    keys.lists("record-history", { record_id: event.subject_id }),
  ],
  // A Record's values are the facts and title of every case of it, and the event names none; its
  // own reads, every list of records, which may show it, and every record's cases, since a value
  // names a Party, read it again, but no case's previews.
  "record.updated": (event) => [
    keys.everyCase(),
    keys.lists("cases", ofProject(event)),
    keys.lists("record-cases"),
    keys.lists("records"),
    keys.lists("record-history", { record_id: event.subject_id }),
  ],
  "comment.created": commentChanged,
  "comment.updated": commentChanged,
  "comment.deleted": commentChanged,
  "comment.resolved": commentChanged,
  "comment.unresolved": commentChanged,
  // A view's events reach its owner, and the Project while it is or was shared; the store holds the
  // Views.
  "view.created": () => [],
  "view.updated": () => [],
  "view.deleted": () => [],
  "definition.changed": (event) => byKind[String(event.payload.kind)]?.(ofProject(event)) ?? [],
  "audit_package.generated": packagesOf,
  "audit_package.failed": packagesOf,
  // A renewed archive timestamp: the package's page reads its archive and newest copy again.
  "audit_package.renewed": packagesOf,
  // A run shows on its case and counts in its process's figures (A).
  "check_run.completed": (event) => [...ofCase(event), keys.lists("processes", ofProject(event))],
  "member.changed": keys.administration,
  "role_grant.changed": keys.administration,
  // A Role's permissions changed: its holders' session, the Roles, and what a grant explains. The
  // event does not say who holds it, so every reader's session reads again. It cannot change who
  // may remind on a case list, since `update-role` switches only `project.export`.
  "role.changed": () => [keys.lists("roles"), keys.session(), keys.everyExplain()],
  // Who may decide for whom: the delegations, the delegate's work, and every case's actions (2).
  "delegation.changed": () => [
    keys.lists("delegations"),
    keys.lists("assignments"),
    keys.everyCase(),
  ],
  "project.changed": () => [keys.lists("projects")],
  // The ceiling in force is in the settings and in every check of a process's draft (A); the
  // Organization's time zone is in the session.
  "organization.changed": () => [
    keys.organizationSettings(),
    keys.lists("processes"),
    keys.session(),
  ],
  // The installed apps, and what uninstalling one closed is read on its cases' own events (ADR 0014).
  "installation.changed": () => [keys.lists("installations")],
  "webhook.changed": () => [keys.lists("webhooks"), keys.lists("webhook-deliveries")],
  // The reader's own inbox (ADR 0012): the store holds its rows; the badge is read again.
  // A reminder the reader set came: its chip leaves the case (review S8).
  "notification.created": (event) => [
    keys.inboxCount(),
    keys.everyUnfilteredCount(),
    keys.lists("inbox-reminders"),
    ...(event.payload.kind === "self_reminder" ? [keys.lists("my-reminders")] : []),
  ],
  "inbox_state.changed": () => [keys.inboxCount(), keys.everyUnfilteredCount()],
  // The reader's own preferences changed in another tab or on another device: their session, and
  // the Profile page's chosen time zone, read with the notification settings.
  "preferences.changed": () => [keys.session(), keys.notificationPreferences()],
  // The owner's own Draft (ADR 0013, section 5): every list of their Drafts, My work's, the
  // palette's, and a case's "Your draft", and the Draft's page, as Claude's realtime dismissal
  // resolves a pending card by its id in every open client.
  "draft.changed": (event) => [
    keys.lists("drafts"),
    keys.draft(event.subject_id),
    // A case brief holds its Drafts, so the case's briefs read them again (wave 6, slice E).
    ...(event.case_id ? [keys.briefs(event.case_id)] : []),
  ],
  // A page saved, frozen, or its writer's place moved (ADR 0016): the case's pages and the page,
  // its revisions, and every Cited by, since its citations moved with its head.
  "page.changed": (event) =>
    event.case_id
      ? [
          keys.pages(event.case_id),
          keys.underCase(event.case_id, "page-revisions"),
          keys.everyCitedBy(),
        ]
      : [keys.everyCitedBy()],
  // A meeting's capture, attendees, or consent, and a batch of its transcript (wave 6; ADR 0018).
  // A meeting is a row of the Context tab of each case it is on, so every case's context is read
  // again, since the event names the meeting alone.
  "meeting.changed": (event) => [
    keys.lists("meetings"),
    keys.meeting(event.subject_id),
    keys.everyContext(),
  ],
  // An item linked to, suggested for, or removed from a case (wave 6, slice K1): its Context tab.
  // A brief rests on the case's context, so whether it is stale is read again too.
  "context.changed": (event) =>
    event.case_id ? [keys.context(event.case_id), keys.briefs(event.case_id)] : [],
  "transcript.changed": (event) => [
    keys.lists("transcript-segments", { meeting_id: event.subject_id }),
  ],
  // A background job ended (quality web-5b, A-5), so nothing polls: a brief job for the reader on
  // the case, which their Brief tab reads as drafting until then; an export's status, in the list
  // and the export's own read; an import's apply or undo, in the list and the import's own read,
  // which is under it.
  "brief.changed": (event) => (event.case_id ? [keys.briefs(event.case_id)] : []),
  "export.changed": (event) => [
    keys.lists("exports"),
    keys.lists("export", { export_id: event.subject_id }),
  ],
  "import.changed": () => [keys.lists("imports")],
};

function unsentOf(message: Extract<EventMessage, { type: "unsent_text.changed" }>): Key {
  // The one subject the place is on, a record's when none other is named.
  const keys = ["case_id", "process_id", "form_id", "policy_id", "object_id"] as const;
  const named = keys.find((key) => message[key]);
  const subject = (named
    ? { [named]: message[named] }
    : { record_id: message.record_id ?? "" }) as unknown as UnsentSubject;
  return unsentList(subject).queryKey;
}

/** A change to the case itself also changes what its commands would do. */
function ofCase(event: Event): Key[] {
  return event.case_id ? [keys.case(event.case_id), keys.casePreviews(event.case_id)] : [];
}
/** A case's list of packages, and the package itself where it was asked for beside a list of cases. */
function packagesOf(event: Event): Key[] {
  if (!event.project_id) return [];
  const asked = auditPackage(event.project_id, event.subject_id).queryKey;
  return event.case_id ? [packageList(event.project_id, event.case_id).queryKey, asked] : [asked];
}
function ofProject(event: Event): Record<string, string> {
  return event.project_id ? { project_id: event.project_id } : {};
}
/**
 * A change to the case: its own reads, the counts its process's list shows, and how many rows each
 * list's filters hide; a record's cases are the store's, which the delta keeps current.
 */
function caseChanged(event: Event): Key[] {
  return [
    ...ofCase(event),
    keys.lists("processes", ofProject(event)),
    keys.everyUnfilteredCount(),
    // Where an Inbox ask stands, and what the reader returned, change with any case (wave 7).
    keys.lists("inbox-standings"),
    keys.lists("inbox-reminders"),
    keys.lists("assignments", { returned: true }),
    keys.lists("work-signals"),
    // Whom cases wait on, which the Filter menu offers by Role (review R2-7).
    keys.everyWaitingOnRoles(),
  ];
}
/**
 * A notice that did not reach its person: the case, and whether its Project now shows Delivery
 * failed (shown-views.ts). Its acknowledgement's end is not watched: the View's read is taken
 * again whenever the list opens, so no case's change reads a case list again.
 */
function noticeFailed(event: Event): Key[] {
  return [...caseChanged(event), deliveryFailingKey(event.project_id ?? undefined)];
}
/**
 * A comment's row, and the unread counts of the case's row and My work's, reach the store; a
 * comment's earlier bodies are read again.
 */
function commentChanged(event: Event): Key[] {
  // A comment's citations are listed under what it cites.
  if (event.case_id)
    return [keys.underCase(event.case_id, "comment-versions"), keys.everyCitedBy()];
  const record = (event.payload as { record_id?: unknown }).record_id;
  return typeof record === "string" ? [keys.lists("comment-versions", { record_id: record })] : [];
}

/** The reads a message makes stale; a heartbeat, or a type this tab does not know, makes none. */
export function invalidationsFor(message: EventMessage): Key[] {
  if (message.type === "heartbeat" || message.type === "reset") return [];
  // The reader's own unsent words changed on another device: the place's field reads them again.
  if (message.type === "unsent_text.changed") return [unsentOf(message)];
  // The reader's own display or last filter of a list changed on another page: theirs follows.
  if (message.type === "view_preference.changed") return [keys.viewPreferences(message.project_id)];
  // Someone else started or ended a draft of a definition this reader may save (AU-11).
  if (message.type === "version_draft.changed")
    return [otherDrafts(message.kind, message.definition_id).queryKey];
  return (stale as Partial<typeof stale>)[message.type]?.(message) ?? [];
}

/**
 * The reads a message makes stale that no key's prefix reaches, each by a filter: every case's
 * readers, on a member's or a grant's change.
 */
export function filtersFor(message: EventMessage): KeyFilters[] {
  return message.type === "member.changed" || message.type === "role_grant.changed"
    ? [filters.everyCaseReaders]
    : [];
}

const STREAM = "/api/v1/events/stream";

/**
 * Where a stream opens: after the cursor the last one reached, so the server replays what this tab
 * missed (ADR 0011), or at the newest event when it has none yet. A browser that reconnects by
 * itself sends the cursor as `Last-Event-ID` instead.
 */
export const streamUrl = (cursor: string | undefined): string =>
  cursor ? `${STREAM}?after=${encodeURIComponent(cursor)}` : STREAM;

/** Events arrive in bursts; their reads are marked stale together this long after the first. */
export const FLUSH_MS = 100;

export type StreamStatus = "open" | "down";

/** A stream that has sent nothing, not even its heartbeat, for this long is taken as dropped. */
const SILENCE_MS = 45_000;
const RETRY_MS = [1_000, 5_000, 15_000, 30_000];

/**
 * Opens the stream and keeps it open: a stream the browser gave up on, or that fell silent, is
 * opened again after a pause that grows, and the session is read again in case it ended. Every
 * message and heartbeat carries the stream's cursor as its id, and a stream opened again resumes
 * after it, so nothing is read again; only the first open, which has no cursor, reads again every
 * read made before it, since an event between that read and the connect was never sent. A
 * `reset`, which the server sends when it cannot resume, reads everything again too. Returns its
 * closer.
 */
export function subscribeToEvents(
  queryClient: QueryClient,
  onStatus: (status: StreamStatus) => void,
): () => void {
  const { store, sync } = replicaOf(queryClient);
  let source: EventSource | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  // The id of the last message or heartbeat: where the next stream resumes.
  let cursor: string | undefined;
  // Each read by its key, or a filter by itself, which is one object per filter.
  const due = new Map<unknown, InvalidateQueryFilters>();
  let flush: ReturnType<typeof setTimeout> | undefined;
  // One invalidation per read per burst; none cancels a refetch already running, and a read in
  // flight is read once more after it lands (stale-after.ts).
  const markStale = (queryKeys: QueryKey[], filtered: KeyFilters[]) => {
    for (const queryKey of queryKeys) due.set(JSON.stringify(queryKey), { queryKey });
    for (const filter of filtered) due.set(filter, filter);
    flush ??= setTimeout(() => {
      flush = undefined;
      for (const filter of due.values()) staleAfter(queryClient, filter);
      due.clear();
    }, FLUSH_MS);
  };

  const reopen = () => {
    source?.close();
    clearTimeout(silence);
    onStatus("down");
    void queryClient.invalidateQueries({ queryKey: sessionOptions.queryKey });
    retry = setTimeout(open, RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]);
  };
  const listen = () => {
    clearTimeout(silence);
    silence = setTimeout(reopen, SILENCE_MS);
  };
  // Every read made before now is read again: on the first open, and on a reset.
  const readAgain = () => {
    const before = Date.now();
    staleAfter(queryClient, { predicate: (query) => query.state.dataUpdatedAt <= before });
  };
  function open() {
    source = new EventSource(streamUrl(cursor));
    listen();
    // With a cursor the server resumes after it: this tab's own `?after=`, or the browser's
    // `Last-Event-ID` when it reconnects by itself.
    source.onopen = () => {
      failures = 0;
      onStatus("open");
      if (cursor === undefined) readAgain();
      // Whatever the store missed while the stream was closed is read as one delta.
      sync.kick();
    };
    source.onmessage = (message) => {
      listen();
      if (message.lastEventId) cursor = message.lastEventId;
      const event = JSON.parse(message.data) as EventMessage;
      if ("sync_id" in event) sync.notify(event.sync_id);
      markStale(invalidationsFor(event), filtersFor(event));
    };
    source.addEventListener("reset", (message) => {
      listen();
      cursor = (message as MessageEvent).lastEventId || undefined;
      sync.reset();
      store.clear();
      readAgain();
    });
    // The browser reconnects by itself after a dropped connection, but not after a refused one.
    source.onerror = () => {
      if (source?.readyState === EventSource.CLOSED) reopen();
      else onStatus("down");
    };
  }

  open();
  return () => {
    source?.close();
    clearTimeout(silence);
    clearTimeout(retry);
    clearTimeout(flush);
  };
}
