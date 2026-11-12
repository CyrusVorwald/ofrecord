import type { EventMessage } from "@ofrecord/schemas";
import type { QueryFilters } from "@tanstack/react-query";

// Query keys, spelled here and nowhere else (keys.test.ts holds the rest of src to it).

type Params = Record<string, unknown>;

declare const built: unique symbol;
/**
 * A query key keys.ts built. Where a key is handed on to be read again, as a write's `invalidates`
 * or an event's stale reads, the type takes this alone, so a key spelled by hand fails to compile.
 */
export type Key = readonly unknown[] & { readonly [built]: true };
/** Brands a key as built here; the one place a key becomes a `Key`. */
const key = <const T extends readonly unknown[]>(parts: T): T & Key => parts as T & Key;
/** A filter of the cache by a key built here. */
export type KeyFilters = Omit<QueryFilters, "queryKey"> & { queryKey: Key };

// How each read is kept fresh (docs/client-architecture.md, Freshness comes from the server). A
// read is current until an event makes it stale (`events.ts`), so the default `staleTime` is
// Infinity (`query-client.ts`); only a read no event covers names a timer, with why, and its site
// takes the number from here. freshness.test.ts holds every read to an entry and every `event`
// entry to the events it names.

/** An event the stream sends that can make a read stale. */
type StreamEvent = Exclude<EventMessage["type"], "heartbeat" | "reset">;

/** How one read is kept fresh. */
export type Freshness =
  /** Read again when one of `events` arrives. */
  | { kind: "event"; events: readonly StreamEvent[] }
  /** Rows the client store keeps current from the change feed (src/lib/replica.ts). */
  | { kind: "store"; why?: string }
  /** Read again on the next use once `ms` old, since no event tells of its change. */
  | { kind: "timer"; ms: number; why: string }
  /** Never changes while the page is open. */
  | { kind: "static"; why?: string }
  /** Read afresh each time it is asked for (`staleTime: 0` at its site). */
  | { kind: "asked" }
  /** No read's key: a prefix that invalidations name to reach the reads under it. */
  | { kind: "prefix" };

const MINUTE = 60_000;
const timer = (ms: number, why: string) => ({ kind: "timer", ms, why }) as const;
const event = (...events: StreamEvent[]) => ({ kind: "event", events }) as const;
const store = { kind: "store" } as const;
const asked = { kind: "asked" } as const;
const prefix = { kind: "prefix" } as const;

/** Every change to a case: its commands, its row, its assignments, and its notices. */
const caseEvents = [
  "case.command_applied",
  "case.requirement_changed",
  "case.stage_changed",
  "case.milestone_reached",
  "case.milestone_lost",
  "case.ended",
  "case.reopened",
  "case.updated",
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
] as const satisfies readonly StreamEvent[];
const administrationEvents = ["member.changed", "role_grant.changed"] as const;
const noSettingEvent = "no event tells of another administrator's change to it";
const noOwnEvent = "the reader's own setting, and no event tells of their change in another tab";

/**
 * How each table's lists are kept fresh, the lists `keys.lists` and `keys.list` build: one entry
 * per table, which is every read under it, so `keys.lists` takes only a table named here.
 */
export const tableFreshness = {
  actors: timer(MINUTE, "no event names a new or renamed actor"),
  assignments: { kind: "store", why: "a delegation's change reads every list again" },
  "attribute-uses": timer(MINUTE, "no event tells what uses an attribute"),
  attributes: event("definition.changed"),
  "audit-events": timer(
    MINUTE,
    "the audit log grows with every act, and no event is sent per entry",
  ),
  // A package's build ends with one of its events, which the toast following it waits on.
  "audit-package": event(
    "audit_package.generated",
    "audit_package.failed",
    "audit_package.renewed",
  ),
  "audit-packages": event(...caseEvents, "audit_package.generated"),
  "audit-views": timer(MINUTE, noSettingEvent),
  "case-readers": event(...caseEvents, ...administrationEvents),
  "case-values": timer(
    MINUTE,
    "a list's value counts follow every case's change, and no event names them",
  ),
  "case-search": timer(MINUTE, "a search by words, which no case's event names"),
  // A grant or membership of the reader's own (`member.changed`, `role_grant.changed` in events.ts)
  // reads its lists again through the store's check (`changesReads` in sync.ts), since a row says
  // whether they may remind; `role.changed` cannot change that, so it reads no case list.
  cases: {
    kind: "store",
    why: "a process's try-it list read under it is asked afresh as it shows (staleTime 0 there)",
  },
  // Everything citing one target, apart from any case: a page's head and a comment move it.
  "cited-by": event(
    "page.changed",
    "comment.created",
    "comment.updated",
    "comment.deleted",
    "comment.resolved",
    "comment.unresolved",
  ),
  "comment-resolutions": { kind: "store", why: "keyed by the threads' standing the store holds" },
  "comment-versions": event("comment.created", "comment.updated", "comment.deleted"),
  comments: { kind: "store", why: "a list as of an instant never changes" },
  connections: timer(MINUTE, noOwnEvent),
  delegations: event("delegation.changed"),
  "document-types": timer(MINUTE, noSettingEvent),
  drafts: event("draft.changed"),
  // An export's status moves only as its job ends, which tells of it (quality web-5b, A-5).
  export: event("export.changed"),
  exports: event("export.changed"),
  "form-versions": {
    kind: "static",
    why: "a check of one draft against its base, or saved versions compared, by its key",
  },
  forms: event("definition.changed"),
  history: event(...caseEvents),
  "hold-choices": asked,
  // An import's apply or Undo in the background ends with its event; a write of the page's own
  // reads it again itself.
  imports: event("import.changed"),
  inbox: store,
  "inbox-reminders": event(...caseEvents, "notification.created"),
  "inbox-standings": asked,
  installations: event("installation.changed"),
  "legal-holds": timer(MINUTE, noSettingEvent),
  /** A meeting's own read is `keys.meeting`; `meeting.changed` names its lists by this table. */
  meetings: prefix,
  members: event(...administrationEvents),
  "my-reminders": timer(
    MINUTE,
    "a reminder set in another tab sends no event; one that comes does",
  ),
  "oauth-clients": timer(MINUTE, noSettingEvent),
  objects: event("definition.changed"),
  "organization-processes": event("definition.changed"),
  "page-revisions": event("page.changed", ...caseEvents),
  pages: event("page.changed", ...caseEvents),
  participants: timer(MINUTE, noSettingEvent),
  "permission-rules": timer(MINUTE, noSettingEvent),
  policies: event("definition.changed"),
  "process-versions": { kind: "static", why: "saved versions compared, which never change" },
  processes: event(
    ...caseEvents,
    "definition.changed",
    "check_run.completed",
    "organization.changed",
  ),
  "project-counts": timer(
    MINUTE,
    "how busy each project is follows every case's and definition's change, and no event names it",
  ),
  projects: event(...administrationEvents, "project.changed"),
  "record-cases": store,
  "record-history": event("record.updated", "record.archived"),
  "record-search": timer(MINUTE, "a search by name, which no record's event names"),
  "record-values": timer(
    MINUTE,
    "a list's value counts follow every record's change, and no event names them",
  ),
  records: event("record.created", "record.updated", "record.archived"),
  "role-grants": event(...administrationEvents),
  roles: timer(
    MINUTE,
    "a Role a template's install adds sends no event; a Role's change sends role.changed",
  ),
  "sign-in-settings": timer(MINUTE, "the deployment profile's, which no event announces"),
  templates: event("definition.changed"),
  /** A meeting's transcript is `keys.transcript`; `transcript.changed` names it by this table. */
  "transcript-segments": prefix,
  unsent: event("unsent_text.changed"),
  "version-drafts": event("version_draft.changed"),
  "view-shown": timer(
    MINUTE,
    "Started by me and Following change with the reader's own acts, which no event names for it",
  ),
  views: store,
  "webhook-deliveries": event("webhook.changed"),
  webhooks: event("webhook.changed"),
  "work-signals": asked,
} as const satisfies Record<string, Freshness>;
export type Table = keyof typeof tableFreshness;

/** What a read's site spreads: the timer its entry names, or nothing, so the default holds. */
export const staleTimeOf = (entry: Freshness): { staleTime?: number } =>
  entry.kind === "timer" ? { staleTime: entry.ms } : {};

// A case's comments key apart: the store keeps them current, so the case's own changes leave them be.
const underCaseOf = (table: Table, params: Params) =>
  typeof params.case_id === "string" && table !== "comments" ? ["case", params.case_id] : [];

export const keys = {
  session: () => key(["session"]),
  /** One of the reader's Drafts, under the drafts so a list's invalidation reaches it (wave 5). */
  draft: (id: string) => key(["drafts", id]),
  /** Every list and read of the reader's Drafts, which a turn of the assistant may add to (wave 6). */
  everyDraft: () => key(["drafts"]),
  /**
   * What one operation would get, as `explain-permission` is asked, beside the rules' list: a rule's
   * or a mode's save and an administration change reach it by `everyExplain`.
   */
  explain: (input: Params) => key(["permission-rules", "explain", input]),
  everyExplain: () => key(["permission-rules", "explain"]),
  everyCase: () => key(["case"]),
  /** What one case's page reads but its previews: the case and its lists. */
  case: (id: string) => key(["case", id]),
  caseDetail: (id: string) => key(["case", id, "detail"]),
  /** A table's lists under one case, whatever their parameters. */
  underCase: (id: string, table: Table) => key(["case", id, table]),
  /** A case's dry runs, apart, so a comment or a record's change does not ask them again. */
  casePreviews: (id: string) => key(["preview", id]),
  casePreview: (id: string, command: string, body: Params) => key(["preview", id, command, body]),
  /** What a Return of a requirement may ask for, read once per case version, with the dry runs. */
  returnCandidates: (
    id: string,
    requirementId: string,
    outcome: string | undefined,
    version: number,
  ) => key(["preview", id, "return-candidates", requirementId, outcome, version]),
  /** A bulk edit's dry run of records, by its body: what it would change and re-check (RL-7). */
  recordsPreview: (body: Params) => key(["preview", "update-records", body]),
  /** A start's dry run, by its body, which no case's change makes stale. */
  startPreview: (projectId: string, body: Params) =>
    key(["preview", "start-case", projectId, body]),
  /** One Assignment as `get-assignment` reads it, under its case so the case's changes reach it. */
  assignment: (caseId: string, id: string) => key(["case", caseId, "assignment", id]),
  /** A table's lists outside any case, or those whose parameters include `params`. */
  lists: (table: Table, params: Params = {}) => key([table, params]),
  list: (table: Table, params: Params, paging: "all" | "pages") =>
    key([...underCaseOf(table, params), table, params, paging]),
  /**
   * One process as `get-process` reads it, or another `read` of it, such as its figures (A), under
   * the Project's processes so a saved version reaches it.
   */
  process: (projectId: string, processId: string, read = "detail") =>
    key(["processes", { project_id: projectId, process_id: processId }, read]),
  /** A draft's check, by the draft and its base, under the Project's processes so a saved version reaches it. */
  processCheck: (projectId: string, processId: string, definition: unknown, base: string | null) =>
    key(["processes", { project_id: projectId, process_id: processId }, "check", definition, base]),
  /**
   * How many rows a list holds without its filters, by the operation and its input, which every
   * change to a case or the inbox makes stale (`everyUnfilteredCount`).
   */
  unfilteredCount: (operation: string, params: Params) =>
    key(["unfiltered-count", operation, params]),
  everyUnfilteredCount: () => key(["unfiltered-count"]),
  /** Getting started's steps (wave 7, CMP-5), read again each time `/` opens. */
  startChecklist: () => key(["start-checklist"]),
  /** How many inbox groups are unread, apart from the inbox's lists so their reads leave it be. */
  inboxCount: () => key(["inbox-count"]),
  /**
   * What an administration change makes stale: the members and their grants, the session's
   * permissions, the projects, which a grant gives or takes, and what a grant explains. The case
   * lists are not here: the reader's own grant or membership reaches them through the store's check
   * (`changesReads` in sync.ts), which reads a list's `summary.may_remind` again.
   */
  administration: (): Key[] => [
    keys.lists("members"),
    keys.lists("role-grants"),
    keys.session(),
    keys.lists("projects"),
    keys.everyExplain(),
    // A member's page reads what was done to them, which an administration change adds to.
    key(["member-history"]),
  ],
  /** What a permission rule's or mode's save makes stale: the rules, and every explanation. */
  permissionRules: (): Key[] => [keys.lists("permission-rules"), keys.everyExplain()],
  /** What removing a member would change (`get-member`), read afresh as each removal is asked. */
  memberRemoval: (memberId: string) => key(["member-removal", memberId]),
  /** What was done to a member lately, from the audit log, on their page. */
  memberHistory: (actorId: string) => key(["member-history", actorId]),
  /** What the deployment serves (`get-meta`), which does not change while the page is open. */
  meta: () => key(["meta"]),
  /** The reader's conversations with the assistant about one scope, and one with its turns (wave 6). */
  conversations: (scope: Params) => key(["conversations", scope]),
  /** The Organization's settings, which no list holds. */
  organizationSettings: () => key(["organization-settings"]),
  /** Who may join by email domain (owner, 22 October). */
  joinDomains: () => key(["join-domains"]),
  /**
   * The Roles a case list's cases wait on, its grouping by whom read for the Filter menu (review
   * N9); not under the list's own key, whose entries are the list's pages.
   */
  waitingOnRoles: (input: Params) => key(["waiting-on-roles", input]),
  /** Every list's Roles, which a case's change makes stale (review R2-7). */
  everyWaitingOnRoles: () => key(["waiting-on-roles"]),
  /**
   * A reading of a list (wave 6), under the Project's processes, which every change to a case
   * makes stale, as process health is.
   */
  insight: (projectId: string, input: Params) =>
    key(["processes", { project_id: projectId }, "insight", input]),
  /** The decisions or requirements a filter keeps (wave 6), under the same, for the same reason. */
  subjectList: (projectId: string, operation: string, input: Params) =>
    key(["processes", { project_id: projectId }, operation, input]),
  /** A mark's first rows from its subject's list, for an answer cut short (R2-20), at its instant. */
  drillRows: (projectId: string, operation: string, input: Params) =>
    key(["processes", { project_id: projectId }, "drill-rows", operation, input]),
  /** The reader's own display of a Project's lists, which only they read (wave 6). */
  viewPreferences: (projectId: string) => key(["view-preferences", projectId]),
  /** The Views pinned as tabs on a Process's or a Record's page (wave 6). */
  viewTabs: (projectId: string, page: Params) => key(["view-tabs", projectId, page]),
  /** The reader's own notification settings, which no list holds. */
  notificationPreferences: () => key(["notification-preferences"]),
  /** The reader's favorite Views, in every Project (wave 6). */
  favoriteViews: () => key(["view-favorites"]),
  /** The Views of a Project the reader subscribes to (wave 6). */
  viewSubscriptions: (projectId: string) => key(["view-subscriptions", projectId]),
  /** Whom a View reaches beyond its owner, which making it private or deleting it takes. */
  viewReaches: (projectId: string) => key(["view-reach", projectId]),
  viewReach: (projectId: string, viewId: string) => key(["view-reach", projectId, viewId]),
  chatIdentities: () => key(["chat-identities"]),
  chatWorkspaces: () => key(["chat-workspaces"]),
  /** The reader's case briefs on a case, under the case so its changes reach them (wave 6, E). */
  briefs: (caseId: string) => key(["case", caseId, "brief"]),
  brief: (caseId: string, outlineId: string | null, meetingId: string | null) =>
    key(["case", caseId, "brief", outlineId, meetingId]),
  /** A Process version's Outlines, which never change once saved. */
  outlines: (processVersionId: string) => key(["process-version", processVersionId, "outlines"]),
  /** What is connected to a case from other apps (wave 6, slice K1). */
  context: (caseId: string) => key(["context", caseId]),
  everyContext: () => key(["context"]),
  /** A case's pages, each page, and its revisions, under the case so its changes reach them. */
  pages: (caseId: string) => key(["case", caseId, "pages"]),
  page: (caseId: string, pageId: string) => key(["case", caseId, "pages", pageId]),
  pageRevision: (caseId: string, pageId: string, revisionId: string) =>
    key(["case", caseId, "pages", pageId, "revision", revisionId]),
  /** What the writer may cite on a case, by the words typed, under the case. */
  referenceTargets: (caseId: string, params: Params) =>
    key(["case", caseId, "reference-targets", params]),
  /** Everything citing one target, apart from any case, since the citing text may be anywhere. */
  everyCitedBy: () => key(["cited-by"]),
  /** The unlinked mentions in a case's rested text, by a hash of its blocks, asked afresh. */
  unlinkedMentions: (caseId: string, hash: string) => key(["unlinked-mentions", caseId, hash]),
  /**
   * One meeting, under the meetings, so `meeting.changed` reaches it (wave 6, slice C); a case's
   * meetings are rows of its context; a meeting's transcript is under its segments, which
   * `transcript.changed` reaches.
   */
  meeting: (meetingId: string) => key(["meetings", meetingId]),
  transcript: (meetingId: string) => key(["transcript-segments", { meeting_id: meetingId }]),
  /** The reader's own notes for a meeting, apart, so no meeting's change reads them again. */
  personalNotes: (meetingId: string) => key(["personal-notes", meetingId]),
  platformSummaries: (meetingId: string) => key(["meetings", meetingId, "platform-summaries"]),
  /** The reader's own calendars, and their events for a case, read live. */
  calendarConnections: () => key(["calendar-connections"]),
  contextAccounts: () => key(["context-accounts"]),
  calendarEvents: (caseId: string) => key(["calendar-connections", "events", caseId]),
  /** A version's bytes and its extracted text, which never change, so no event makes them stale. */
  documentFile: (id: string) => key(["document-file", id]),
  textRendition: (id: string) => key(["text-rendition", id]),
};

/**
 * How old a session `/` may follow to its home (routes/_app.index.tsx): see `readFreshness.session`
 * for why that one site has a bound of its own.
 */
export const HOME_BOUND_MS = MINUTE;

/** How each of the other reads in `keys` is kept fresh, by the factory that builds its key. */
export const readFreshness = {
  // The resolved home is the one part no event of the reader's reaches (a View unshared or deleted,
  // a Project archived by someone else), so `/` reads it again once a minute old before it sends
  // the reader there (routes/_app.index.tsx), the one place it is used.
  session: event(
    "member.changed",
    "role_grant.changed",
    "role.changed",
    "organization.changed",
    "preferences.changed",
  ),
  draft: event("draft.changed"),
  everyDraft: prefix,
  explain: timer(MINUTE, "no event tells of another administrator's change to the rules"),
  everyExplain: prefix,
  everyCase: prefix,
  case: prefix,
  caseDetail: event(...caseEvents, "evidence.added", "document.updated"),
  underCase: prefix,
  casePreviews: prefix,
  casePreview: timer(
    30_000,
    "a dry run asked on hover is kept briefly so hovering again asks nothing; its dialog asks afresh (staleTime 0 there)",
  ),
  returnCandidates: event(...caseEvents),
  recordsPreview: timer(MINUTE, "a bulk edit's dry run is keyed by its body, which no event names"),
  startPreview: timer(
    30_000,
    "a start's dry run belongs to no case yet; kept briefly so hovering again asks nothing",
  ),
  assignment: event(...caseEvents),
  process: event(...caseEvents, "definition.changed", "check_run.completed"),
  processCheck: event("definition.changed", "organization.changed"),
  unfilteredCount: event(...caseEvents, "notification.created", "inbox_state.changed"),
  everyUnfilteredCount: prefix,
  startChecklist: asked,
  inboxCount: event("notification.created", "inbox_state.changed"),
  administration: prefix,
  permissionRules: prefix,
  memberRemoval: asked,
  memberHistory: event(...administrationEvents),
  meta: { kind: "static", why: "what the deployment serves" },
  conversations: timer(MINUTE, "a conversation had in another tab sends no event"),
  organizationSettings: event("organization.changed"),
  joinDomains: timer(MINUTE, noSettingEvent),
  waitingOnRoles: event(...caseEvents),
  everyWaitingOnRoles: prefix,
  insight: event(...caseEvents, "definition.changed"),
  subjectList: event(...caseEvents, "definition.changed"),
  drillRows: {
    kind: "static",
    why: "pinned to the answer's instant; a changed case reads a new answer, whose instant keys a new read",
  },
  viewPreferences: event("view_preference.changed"),
  viewTabs: timer(MINUTE, "no event tells of a View pinned or unpinned elsewhere"),
  notificationPreferences: timer(MINUTE, noOwnEvent),
  favoriteViews: timer(MINUTE, noOwnEvent),
  viewSubscriptions: timer(MINUTE, noOwnEvent),
  viewReaches: prefix,
  viewReach: asked,
  chatIdentities: timer(MINUTE, noOwnEvent),
  chatWorkspaces: timer(MINUTE, noOwnEvent),
  briefs: prefix,
  // The case's events, its Drafts', its context's, and its brief job's end reach it (A-5).
  brief: event(...caseEvents, "draft.changed", "context.changed", "brief.changed"),
  outlines: { kind: "static", why: "a saved Process version's Outlines" },
  context: event("context.changed", "meeting.changed"),
  everyContext: prefix,
  pages: prefix,
  page: event("page.changed", ...caseEvents),
  pageRevision: event("page.changed", ...caseEvents),
  referenceTargets: timer(
    30_000,
    "what may be cited moves with the case's pages, comments and transcripts, whose events reach only their own reads",
  ),
  everyCitedBy: prefix,
  unlinkedMentions: asked,
  meeting: event("meeting.changed"),
  transcript: event("transcript.changed"),
  personalNotes: {
    kind: "static",
    why: "the reader's own notes, which only their editor here changes",
  },
  platformSummaries: event("meeting.changed"),
  calendarConnections: timer(MINUTE, noOwnEvent),
  contextAccounts: timer(MINUTE, noOwnEvent),
  calendarEvents: timer(
    MINUTE,
    "read live from an outside calendar, which sends OfRecord no event",
  ),
  documentFile: { kind: "static", why: "a version's bytes" },
  textRendition: { kind: "static", why: "a version's extracted text" },
} as const satisfies Record<Exclude<keyof typeof keys, "lists" | "list">, Freshness>;

export const filters = {
  /** The lists under a case, less its detail. */
  caseLists: (id: string): KeyFilters => ({
    queryKey: keys.case(id),
    predicate: ({ queryKey: key }) => key[2] !== "detail",
  }),
  /**
   * Every case's readers, which a member's or a grant's change makes stale; they sit under each
   * case, so no prefix reaches them all.
   */
  everyCaseReaders: {
    queryKey: keys.everyCase(),
    predicate: ({ queryKey: key }) => key[2] === "case-readers",
  } satisfies KeyFilters,
};
