import type { QueryFilters } from "@tanstack/react-query";

// Query keys, spelled here and nowhere else (keys.test.ts holds the rest of src to it).

type Params = Record<string, unknown>;

// A case's comments key apart: the store keeps them current, so the case's own changes leave them be.
const underCaseOf = (table: string, params: Params) =>
  typeof params.case_id === "string" && table !== "comments" ? ["case", params.case_id] : [];

export const keys = {
  session: () => ["session"] as const,
  /** One of the reader's Drafts, under the drafts so a list's invalidation reaches it (wave 5). */
  draft: (id: string) => ["drafts", id] as const,
  /** Every list and read of the reader's Drafts, which a turn of the assistant may add to (wave 6). */
  everyDraft: () => ["drafts"] as const,
  /** What one operation would get, as `explain-permission` is asked, under the rules so a change reaches it. */
  explain: (input: Params) => ["permission-rules", "explain", input] as const,
  everyCase: () => ["case"] as const,
  /** What one case's page reads but its previews: the case and its lists. */
  case: (id: string) => ["case", id] as const,
  caseDetail: (id: string) => ["case", id, "detail"] as const,
  /** A table's lists under one case, whatever their parameters. */
  underCase: (id: string, table: string) => ["case", id, table] as const,
  /** A case's dry runs, apart, so a comment or a record's change does not ask them again. */
  casePreviews: (id: string) => ["preview", id] as const,
  casePreview: (id: string, command: string, body: Params) =>
    ["preview", id, command, body] as const,
  /** What a Return of a requirement may ask for, read once per case version, with the dry runs. */
  returnCandidates: (
    id: string,
    requirementId: string,
    outcome: string | undefined,
    version: number,
  ) => ["preview", id, "return-candidates", requirementId, outcome, version] as const,
  /** A bulk edit's dry run of records, by its body: what it would change and re-check (RL-7). */
  recordsPreview: (body: Params) => ["preview", "update-records", body] as const,
  /** A start's dry run, by its body, which no case's change makes stale. */
  startPreview: (projectId: string, body: Params) =>
    ["preview", "start-case", projectId, body] as const,
  /** One Assignment as `get-assignment` reads it, under its case so the case's changes reach it. */
  assignment: (caseId: string, id: string) => ["case", caseId, "assignment", id] as const,
  /** A table's lists outside any case, or those whose parameters include `params`. */
  lists: (table: string, params: Params = {}) => [table, params] as const,
  list: (table: string, params: Params, paging: "all" | "pages") => [
    ...underCaseOf(table, params),
    table,
    params,
    paging,
  ],
  /**
   * One process as `get-process` reads it, or another `read` of it, such as its figures (A), under
   * the Project's processes so a saved version reaches it.
   */
  process: (projectId: string, processId: string, read = "detail") =>
    ["processes", { project_id: projectId, process_id: processId }, read] as const,
  /** A draft's check, by the draft and its base, under the Project's processes so a saved version reaches it. */
  processCheck: (projectId: string, processId: string, definition: unknown, base: string | null) =>
    [
      "processes",
      { project_id: projectId, process_id: processId },
      "check",
      definition,
      base,
    ] as const,
  /** How many assignments wait on the reader, under the assignments so their invalidation reaches it. */
  /**
   * How many rows a list holds without its filters, by the operation and its input, which every
   * change to a case or the inbox makes stale (`everyUnfilteredCount`).
   */
  unfilteredCount: (operation: string, params: Params) =>
    ["unfiltered-count", operation, params] as const,
  everyUnfilteredCount: () => ["unfiltered-count"] as const,
  /** Getting started's steps (wave 7, CMP-5), read again each time `/` opens. */
  startChecklist: () => ["start-checklist"] as const,
  /** How many inbox groups are unread, apart from the inbox's lists so their reads leave it be. */
  inboxCount: () => ["inbox-count"] as const,
  /**
   * What an administration change makes stale: the members and their grants, the session's
   * permissions, and the projects, which a grant gives or takes.
   */
  administration: () => [
    keys.lists("members"),
    keys.lists("role-grants"),
    keys.session(),
    keys.lists("projects"),
    // A member's page reads what was done to them, which an administration change adds to.
    ["member-history"],
  ],
  /** What removing a member would change (`get-member`), read afresh as each removal is asked. */
  memberRemoval: (memberId: string) => ["member-removal", memberId] as const,
  /** What was done to a member lately, from the audit log, on their page. */
  memberHistory: (actorId: string) => ["member-history", actorId] as const,
  /** What the deployment serves (`get-meta`), which does not change while the page is open. */
  meta: () => ["meta"] as const,
  /** The reader's conversations with the assistant about one scope, and one with its turns (wave 6). */
  conversations: (scope: Params) => ["conversations", scope] as const,
  conversation: (id: string) => ["conversations", "one", id] as const,
  /** The Organization's settings, which no list holds. */
  organizationSettings: () => ["organization-settings"] as const,
  /** The open deadlines that count on an earlier calendar: the dry run of `recompute-deadlines`. */
  deadlinePlan: () => ["deadline-plan"] as const,
  /** Who may join by email domain (owner, 22 October). */
  joinDomains: () => ["join-domains"] as const,
  /**
   * A reading of a list (wave 6), under the Project's processes, which every change to a case
   * makes stale, as process health is.
   */
  /**
   * The Roles a case list's cases wait on, its grouping by whom read for the Filter menu (review
   * N9); not under the list's own key, whose entries are the list's pages.
   */
  waitingOnRoles: (input: Params) => ["waiting-on-roles", input] as const,
  /** Every list's Roles, which a case's change makes stale (review R2-7). */
  everyWaitingOnRoles: () => ["waiting-on-roles"] as const,
  insight: (projectId: string, input: Params) =>
    ["processes", { project_id: projectId }, "insight", input] as const,
  /** The decisions or requirements a filter keeps (wave 6), under the same, for the same reason. */
  subjectList: (projectId: string, operation: string, input: Params) =>
    ["processes", { project_id: projectId }, operation, input] as const,
  /** A stored query run, which never changes. */
  queryRun: (id: string) => ["query-run", id] as const,
  /** The reader's own display of a Project's lists, which only they read (wave 6). */
  viewPreferences: (projectId: string) => ["view-preferences", projectId] as const,
  /** The Views pinned as tabs on a Process's or a Record's page (wave 6). */
  viewTabs: (projectId: string, page: Params) => ["view-tabs", projectId, page] as const,
  /** The reader's own notification settings, which no list holds. */
  notificationPreferences: () => ["notification-preferences"] as const,
  /** The reader's favourite Views, in every Project (wave 6). */
  favouriteViews: () => ["view-favourites"] as const,
  /** The Views of a Project the reader subscribes to (wave 6). */
  viewSubscriptions: (projectId: string) => ["view-subscriptions", projectId] as const,
  /** Whom a View reaches beyond its owner, which making it private or deleting it takes. */
  viewReaches: (projectId: string) => ["view-reach", projectId] as const,
  viewReach: (projectId: string, viewId: string) => ["view-reach", projectId, viewId] as const,
  chatIdentities: () => ["chat-identities"] as const,
  chatWorkspaces: () => ["chat-workspaces"] as const,
  /** The reader's case briefs on a case, under the case so its changes reach them (wave 6, E). */
  briefs: (caseId: string) => ["case", caseId, "brief"] as const,
  brief: (caseId: string, outlineId: string | null, meetingId: string | null) =>
    ["case", caseId, "brief", outlineId, meetingId] as const,
  /** A Process version's Outlines, which never change once saved. */
  outlines: (processVersionId: string) =>
    ["process-version", processVersionId, "outlines"] as const,
  /** What is connected to a case from other apps (wave 6, slice K1). */
  context: (caseId: string) => ["context", caseId] as const,
  everyContext: () => ["context"] as const,
  /** A case's pages, each page, and its revisions, under the case so its changes reach them. */
  pages: (caseId: string) => ["case", caseId, "pages"] as const,
  pageList: (caseId: string) => ["case", caseId, "pages", "list"] as const,
  page: (caseId: string, pageId: string) => ["case", caseId, "pages", pageId] as const,
  pageRevisions: (caseId: string, pageId: string) =>
    ["case", caseId, "pages", pageId, "revisions"] as const,
  pageRevision: (caseId: string, pageId: string, revisionId: string) =>
    ["case", caseId, "pages", pageId, "revision", revisionId] as const,
  /** What the writer may cite on a case, by the words typed, under the case. */
  referenceTargets: (caseId: string, params: Params) =>
    ["case", caseId, "reference-targets", params] as const,
  /** Everything citing one target, apart from any case, since the citing text may be anywhere. */
  citedBy: (kind: string, id: string) => ["cited-by", kind, id] as const,
  everyCitedBy: () => ["cited-by"] as const,
  /**
   * One meeting, under the meetings, so `meeting.changed` reaches it (wave 6, slice C); a case's
   * meetings are rows of its context; a meeting's transcript is under its segments, which
   * `transcript.changed` reaches.
   */
  meeting: (meetingId: string) => ["meetings", meetingId] as const,
  transcript: (meetingId: string) => ["transcript-segments", { meeting_id: meetingId }] as const,
  /** The reader's own notes for a meeting, apart, so no meeting's change reads them again. */
  personalNotes: (meetingId: string) => ["personal-notes", meetingId] as const,
  platformSummaries: (meetingId: string) => ["meetings", meetingId, "platform-summaries"] as const,
  /** The reader's own calendars, and their events for a case, read live. */
  calendarConnections: () => ["calendar-connections"] as const,
  contextAccounts: () => ["context-accounts"] as const,
  calendarEvents: (caseId: string) => ["calendar-connections", "events", caseId] as const,
  /** A version's bytes and its extracted text, which never change, so no event makes them stale. */
  documentFile: (id: string) => ["document-file", id] as const,
  textRendition: (id: string) => ["text-rendition", id] as const,
};

export const filters = {
  /** The lists under a case, less its detail. */
  caseLists: (id: string): QueryFilters => ({
    queryKey: keys.case(id),
    predicate: ({ queryKey: key }) => key[2] !== "detail",
  }),
};
