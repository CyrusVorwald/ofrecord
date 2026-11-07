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

// A case's comments key apart: the store keeps them current, so the case's own changes leave them be.
const underCaseOf = (table: string, params: Params) =>
  typeof params.case_id === "string" && table !== "comments" ? ["case", params.case_id] : [];

export const keys = {
  session: () => key(["session"]),
  /** One of the reader's Drafts, under the drafts so a list's invalidation reaches it (wave 5). */
  draft: (id: string) => key(["drafts", id]),
  /** Every list and read of the reader's Drafts, which a turn of the assistant may add to (wave 6). */
  everyDraft: () => key(["drafts"]),
  /** What one operation would get, as `explain-permission` is asked, under the rules so a change reaches it. */
  explain: (input: Params) => key(["permission-rules", "explain", input]),
  everyCase: () => key(["case"]),
  /** What one case's page reads but its previews: the case and its lists. */
  case: (id: string) => key(["case", id]),
  caseDetail: (id: string) => key(["case", id, "detail"]),
  /** A table's lists under one case, whatever their parameters. */
  underCase: (id: string, table: string) => key(["case", id, table]),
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
  lists: (table: string, params: Params = {}) => key([table, params]),
  list: (table: string, params: Params, paging: "all" | "pages") =>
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
   * permissions, and the projects, which a grant gives or takes.
   */
  administration: (): Key[] => [
    keys.lists("members"),
    keys.lists("role-grants"),
    keys.session(),
    keys.lists("projects"),
    // A member's page reads what was done to them, which an administration change adds to.
    key(["member-history"]),
  ],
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
   * A reading of a list (wave 6), under the Project's processes, which every change to a case
   * makes stale, as process health is.
   */
  /**
   * The Roles a case list's cases wait on, its grouping by whom read for the Filter menu (review
   * N9); not under the list's own key, whose entries are the list's pages.
   */
  waitingOnRoles: (input: Params) => key(["waiting-on-roles", input]),
  /** Every list's Roles, which a case's change makes stale (review R2-7). */
  everyWaitingOnRoles: () => key(["waiting-on-roles"]),
  insight: (projectId: string, input: Params) =>
    key(["processes", { project_id: projectId }, "insight", input]),
  /** The decisions or requirements a filter keeps (wave 6), under the same, for the same reason. */
  subjectList: (projectId: string, operation: string, input: Params) =>
    key(["processes", { project_id: projectId }, operation, input]),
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
  pageList: (caseId: string) => key(["case", caseId, "pages", "list"]),
  page: (caseId: string, pageId: string) => key(["case", caseId, "pages", pageId]),
  pageRevisions: (caseId: string, pageId: string) =>
    key(["case", caseId, "pages", pageId, "revisions"]),
  pageRevision: (caseId: string, pageId: string, revisionId: string) =>
    key(["case", caseId, "pages", pageId, "revision", revisionId]),
  /** What the writer may cite on a case, by the words typed, under the case. */
  referenceTargets: (caseId: string, params: Params) =>
    key(["case", caseId, "reference-targets", params]),
  /** Everything citing one target, apart from any case, since the citing text may be anywhere. */
  citedBy: (kind: string, id: string) => key(["cited-by", kind, id]),
  everyCitedBy: () => key(["cited-by"]),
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

export const filters = {
  /** The lists under a case, less its detail. */
  caseLists: (id: string): KeyFilters => ({
    queryKey: keys.case(id),
    predicate: ({ queryKey: key }) => key[2] !== "detail",
  }),
};
