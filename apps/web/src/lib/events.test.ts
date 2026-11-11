import { type EventMessage, type EventType, eventTypes } from "@ofrecord/schemas";
import {
  onlineManager,
  partialMatchKey,
  QueryClient,
  type QueryKey,
  QueryObserver,
} from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { caseDrafts, draftOptions, openDrafts } from "./act-drafts";
import {
  FLUSH_MS,
  invalidationsFor,
  type StreamStatus,
  streamUrl,
  subscribeToEvents,
} from "./events";
import { keys } from "./keys";
import { sessionOptions } from "./session";
import { deliveryFailingKey } from "./shown-views";
import {
  attributeList,
  auditPackage,
  commentList,
  commentVersions,
  exportList,
  exportRow,
  formList,
  formVersionList,
  grantList,
  memberList,
  objectList,
  organizationSettingsOptions,
  packageList,
  policyList,
  policyOptions,
  projectList,
  readerList,
  recordCases,
  recordHistory,
  recordOptions,
  records,
  templateList,
} from "./tables";

const caseId = "case-1";
const projectId = "project-1";
const subject = "subject-1";

const message = (type: EventType, caseScoped = true, payload = {}): EventMessage => ({
  id: "event-1",
  sync_id: "41",
  type,
  subject_id: subject,
  project_id: projectId,
  case_id: caseScoped ? caseId : null,
  occurred_at: "2026-09-27T10:00:00.000Z",
  payload,
});

const theCase = keys.case(caseId);
const previews = keys.casePreviews(caseId);
const projectCases = keys.lists("cases", { project_id: projectId });
const everyAssignmentList = keys.lists("assignments");
const projectProcesses = keys.lists("processes", { project_id: projectId });
// The case lists, My work's rows, the comments now, and the Views are the store's, which the delta
// keeps current (src/lib/replica.ts), so no event reads them again.
const projectFailing = deliveryFailingKey(projectId);
// How many rows each list's filters hide is counted again on any case's change.
const unfilteredCounts = keys.everyUnfilteredCount();
// Where an Inbox ask stands and what the reader returned change with any case (wave 7).
const caseChanged = [
  theCase,
  previews,
  projectProcesses,
  unfilteredCounts,
  keys.lists("inbox-standings"),
  keys.lists("inbox-reminders"),
  keys.lists("assignments", { returned: true }),
  keys.lists("work-signals"),
  keys.everyWaitingOnRoles(),
];
const noticeFailed = [...caseChanged, projectFailing];
const packages = packageList(projectId, caseId).queryKey;
// A comment also changes the cases followed with comments unread, and its earlier bodies.
const commentChanged = [keys.underCase(caseId, "comment-versions"), keys.everyCitedBy()];

const administration = ["member.changed", "role_grant.changed", "project.changed"] as const;

/**
 * What an event must make stale, and a few reads it must leave be, each held by `partialMatchKey`
 * as the cache matches a read to an invalidation. An event whose `reaches` is empty marks nothing.
 */
type Reach = { reaches: QueryKey[]; misses?: QueryKey[] };

const otherCase = keys.case("case-2");
// The store keeps a Project's case lists current, so no case's change reads them again.
const caseListPages = keys.list("cases", { project_id: projectId, limit: 50 }, "pages");
const caseReach: Reach = {
  reaches: caseChanged,
  misses: [
    otherCase,
    caseListPages,
    keys.lists("records"),
    commentList({ case_id: caseId }).queryKey,
  ],
};
const noticeReach: Reach = { ...caseReach, reaches: noticeFailed };
const ofCaseReach: Reach = {
  reaches: [keys.caseDetail(caseId), previews],
  misses: [otherCase, projectProcesses, caseListPages],
};
const commentReach: Reach = {
  reaches: commentChanged,
  misses: [keys.caseDetail(caseId), commentList({ case_id: caseId }).queryKey, previews],
};
const packageReach: Reach = {
  reaches: [packages, auditPackage(projectId, subject).queryKey],
  misses: [keys.caseDetail(caseId), previews, auditPackage(projectId, "another-package").queryKey],
};
const nothing: Reach = { reaches: [] };

/**
 * What each event makes stale; a Record's reads are only reached through every case, and an
 * assignment's events reach what a case's change does, the store holding My work's rows. The
 * administration events are held to the reads they reach below. A new event type must name its
 * entry here.
 */
const expected: Record<
  Exclude<EventType, (typeof administration)[number] | "definition.changed">,
  Reach
> = {
  "case.command_applied": caseReach,
  "case.requirement_changed": caseReach,
  "case.stage_changed": caseReach,
  "case.milestone_reached": caseReach,
  "case.milestone_lost": caseReach,
  "case.ended": caseReach,
  "case.reopened": caseReach,
  "case.updated": caseReach,
  "case.requirement_no_one_able": {
    ...caseReach,
    reaches: [...caseChanged, keys.lists("view-shown", { project_id: projectId, view: "no-one" })],
  },
  "assignment.created": caseReach,
  "assignment.reassigned": caseReach,
  "assignment.closed": caseReach,
  "assignment.overdue": caseReach,
  "assignment.reminded": caseReach,
  "notice.bounced": noticeReach,
  "notice.blocked": noticeReach,
  "notice.complained": noticeReach,
  "notice.unopened": noticeReach,
  "document_version.ready": nothing,
  "document_version.failed": nothing,
  "document_version.stale": ofCaseReach,
  "evidence.added": ofCaseReach,
  "document.created": nothing,
  "document.updated": { reaches: [keys.everyCase()], misses: [keys.lists("records")] },
  "document.archived": { reaches: [keys.everyCase()], misses: [keys.lists("records")] },
  "record.created": { reaches: [keys.lists("records")], misses: [keys.everyCase()] },
  "record.archived": {
    reaches: [keys.lists("records"), keys.lists("record-history", { record_id: subject })],
    misses: [keys.everyCase(), keys.lists("record-history", { record_id: "another-record" })],
  },
  "record.updated": {
    reaches: [
      keys.everyCase(),
      projectCases,
      keys.lists("record-cases"),
      keys.lists("records"),
      keys.lists("record-history", { record_id: subject }),
    ],
    misses: [previews, keys.lists("record-history", { record_id: "another-record" })],
  },
  "comment.created": commentReach,
  "comment.updated": commentReach,
  "comment.deleted": commentReach,
  "comment.resolved": commentReach,
  "comment.unresolved": commentReach,
  "view.created": nothing,
  "view.updated": nothing,
  "view.deleted": nothing,
  "audit_package.generated": packageReach,
  "audit_package.failed": packageReach,
  "audit_package.renewed": packageReach,
  "check_run.completed": {
    reaches: [theCase, previews, projectProcesses],
    misses: [otherCase, keys.lists("records")],
  },
  "organization.changed": {
    reaches: [keys.organizationSettings(), keys.lists("processes"), keys.session()],
    misses: [theCase, keys.lists("members")],
  },
  // A Role's permissions changed: its holders' session, the Roles, and what a grant explains.
  // And the case lists, whose rows say whether the reader may remind (engine:K-1).
  "role.changed": {
    reaches: [keys.lists("roles"), keys.session(), keys.everyExplain(), caseListPages],
    misses: [keys.lists("members"), keys.lists("permission-rules")],
  },
  "installation.changed": { reaches: [keys.lists("installations")], misses: [keys.session()] },
  "webhook.changed": {
    reaches: [keys.lists("webhooks"), keys.lists("webhook-deliveries")],
    misses: [keys.lists("installations")],
  },
  "notification.created": {
    reaches: [keys.inboxCount(), unfilteredCounts, keys.lists("inbox-reminders")],
    misses: [keys.lists("my-reminders"), keys.lists("inbox")],
  },
  "inbox_state.changed": {
    reaches: [keys.inboxCount(), unfilteredCounts],
    misses: [keys.lists("inbox"), keys.lists("inbox-reminders")],
  },
  // The reader's own preferences changed in another tab or on another device.
  "preferences.changed": {
    reaches: [keys.session(), keys.notificationPreferences()],
    misses: [keys.viewPreferences(projectId)],
  },
  "delegation.changed": {
    reaches: [keys.lists("delegations"), everyAssignmentList, keys.everyCase()],
    misses: [keys.lists("records")],
  },
  // A Draft a client made reaches My work and the palette at once (parity P-A1).
  "draft.changed": {
    reaches: [keys.lists("drafts"), keys.draft(subject), keys.briefs(caseId)],
    misses: [keys.draft("another-draft"), keys.caseDetail(caseId)],
  },
  // A page's change reaches its case's pages, their revisions, and every Cited by (ADR 0016).
  "page.changed": {
    reaches: [
      keys.pages(caseId),
      keys.list("page-revisions", { case_id: caseId, page_id: "page-1" }, "pages"),
      keys.everyCitedBy(),
    ],
    misses: [keys.pages("case-2"), keys.caseDetail(caseId)],
  },
  "meeting.changed": {
    reaches: [keys.lists("meetings"), keys.meeting(subject), keys.everyContext()],
    misses: [keys.meeting("another-meeting"), keys.personalNotes(subject)],
  },
  "context.changed": {
    reaches: [keys.context(caseId), keys.briefs(caseId)],
    misses: [keys.context("case-2"), keys.caseDetail(caseId)],
  },
  "transcript.changed": {
    reaches: [keys.lists("transcript-segments", { meeting_id: subject })],
    misses: [keys.transcript("another-meeting"), keys.meeting(subject)],
  },
  // A background job's end: the reader's briefs on the case, an export's row and the list, and the
  // imports (quality web-5b, A-5).
  "brief.changed": {
    reaches: [keys.briefs(caseId)],
    misses: [keys.briefs("case-2"), keys.caseDetail(caseId)],
  },
  "export.changed": {
    reaches: [exportList.queryKey, exportRow(subject).queryKey],
    misses: [exportRow("another-export").queryKey],
  },
  "import.changed": {
    reaches: [keys.lists("imports"), keys.lists("imports", { import_id: subject })],
    misses: [keys.lists("records")],
  },
};

/** Whether any of the marked invalidations reaches the read, as the cache matches them. */
const reaching = (marked: QueryKey[]) => (read: QueryKey) =>
  marked.some((key) => partialMatchKey(read, key));

describe("invalidationsFor", () => {
  it("reads the reader's reminders again when one they set came (review S8)", () => {
    expect(
      invalidationsFor(message("notification.created", true, { kind: "self_reminder" })),
    ).toContainEqual(keys.lists("my-reminders"));
  });

  it.each(eventTypes.filter((t) => t in expected) as (keyof typeof expected)[])(
    "%s marks its reads stale and leaves the rest",
    (type) => {
      const marked = invalidationsFor(message(type));
      const { reaches, misses = [] } = expected[type];
      if (reaches.length === 0) expect(marked).toEqual([]);
      const hits = reaching(marked);
      expect(reaches.filter((read) => !hits(read))).toEqual([]);
      expect(misses.filter(hits)).toEqual([]);
    },
  );

  it("a background job's end makes its reads stale (brief, export, import)", () => {
    const reaches = (type: EventType, read: QueryKey, caseScoped = true) =>
      reaching(invalidationsFor(message(type, caseScoped)))(read);
    expect(reaches("brief.changed", keys.brief(caseId, null, "meeting-1"))).toBe(true);
    expect(reaches("export.changed", exportRow(subject).queryKey, false)).toBe(true);
    expect(reaches("export.changed", exportList.queryKey, false)).toBe(true);
    expect(reaches("import.changed", keys.lists("imports", { import_id: subject }))).toBe(true);
    // An audit package's end reaches it as before.
    expect(reaches("audit_package.generated", auditPackage(projectId, subject).queryKey)).toBe(
      true,
    );
  });

  /**
   * A definition's change reaches, in another tab, what its kind is read in: a process's page, the
   * new case page, and the templates; a form's and a policy's own reads and versions, and the new
   * case page's fields; an object's tabs and the process editor's applicability picker.
   */
  it.each([
    [
      "process",
      [
        keys.process(projectId, "process-1"),
        keys.list("processes", { project_id: projectId, startable: true, limit: 200 }, "all"),
        templateList(projectId).queryKey,
      ],
    ],
    ["form", [formList(projectId).queryKey, formVersionList("form-1").queryKey, projectProcesses]],
    ["policy", [policyList(projectId).queryKey, policyOptions("policy-1", "2026-10-06").queryKey]],
    ["object", [objectList(projectId).queryKey, attributeList({ object_id: "object-1" }).queryKey]],
    ["attribute", [attributeList({ process_id: "process-1" }).queryKey]],
  ])("definition.changed of a %s reaches what reads it", (kind, reads) => {
    const marked = invalidationsFor(message("definition.changed", false, { kind }));
    for (const read of reads) expect(marked.some((key) => partialMatchKey(read, key))).toBe(true);
  });

  it("marks nothing for a definition of a kind this tab does not know", () => {
    const later = message("definition.changed", false, { kind: "view" });
    expect(invalidationsFor(later)).toEqual([]);
  });

  it.each(["audit_package.generated", "audit_package.failed"] as const)(
    "%s reads the case's packages again and leaves the rest of the case",
    (type) => {
      const marked = invalidationsFor(message(type));
      const reaches = (read: QueryKey) => marked.some((key) => partialMatchKey(read, key));
      expect(reaches(packages)).toBe(true);
      expect(reaches(keys.caseDetail(caseId))).toBe(false);
      expect(reaches(keys.casePreviews(caseId))).toBe(false);
      expect(reaches(keys.list("history", { case_id: caseId }, "pages"))).toBe(false);
    },
  );

  it.each(["audit_package.generated", "audit_package.failed"] as const)(
    "%s of a package of several cases reads that package again",
    (type) => {
      const marked = invalidationsFor(message(type, false));
      const reaches = (read: QueryKey) => marked.some((key) => partialMatchKey(read, key));
      expect(reaches(auditPackage(projectId, subject).queryKey)).toBe(true);
      expect(reaches(packages)).toBe(false);
    },
  );

  it("organization.changed reaches the settings, the session's time zone, and every process's read and draft check", () => {
    const marked = invalidationsFor(message("organization.changed", false));
    const reaches = (read: QueryKey) => marked.some((key) => partialMatchKey(read, key));
    for (const read of [
      organizationSettingsOptions.queryKey,
      keys.process(projectId, "process-1"),
      keys.processCheck(projectId, "process-1", {}, null),
      keys.list("processes", { project_id: projectId, limit: 200 }, "all"),
      sessionOptions.queryKey,
    ])
      expect(reaches(read)).toBe(true);
  });

  it.each(administration)("%s reads again what the settings show of it", (type) => {
    const marked = invalidationsFor(message(type, false));
    const reaches = (read: QueryKey) => marked.some((key) => partialMatchKey(read, key));
    expect(reaches(projectList.queryKey)).toBe(true);
    const settings = [memberList.queryKey, grantList.queryKey, keys.session()];
    expect(settings.map(reaches)).toEqual(settings.map(() => type !== "project.changed"));
  });

  it("reaches a changed record's page, its history, and every list of records", () => {
    const marked = invalidationsFor(message("record.updated", false));
    const reaches = (read: QueryKey) => marked.some((key) => partialMatchKey(read, key));
    for (const read of [
      recordOptions(subject).queryKey,
      recordOptions(subject, "2026-09-27T09:00:00.000Z").queryKey,
      recordHistory.infiniteListOptions({ record_id: subject, limit: 50 }).queryKey,
      records.infiniteListOptions({ object_id: "object-1", limit: 50 }).queryKey,
    ])
      expect(reaches(read)).toBe(true);
    expect(reaches(recordHistory.infiniteListOptions({ record_id: "other" }).queryKey)).toBe(false);
  });

  it.each([
    ["record.updated", true],
    ["case.ended", false],
    ["comment.created", false],
  ] as const)(
    "%s reaches a record's cases: %s, the store keeping them current",
    (type, reached) => {
      const read = recordCases.infiniteListOptions({ record_id: "party-1", limit: 50 }).queryKey;
      expect(invalidationsFor(message(type)).some((key) => partialMatchKey(read, key))).toBe(
        reached,
      );
    },
  );

  it("reaches a record's comments' earlier bodies from a comment on it, and leaves its comments to the store", () => {
    const onRecord = { ...message("comment.updated", false), payload: { record_id: "record-1" } };
    const marked = invalidationsFor(onRecord);
    const reaches = (read: QueryKey) => marked.some((key) => partialMatchKey(read, key));
    expect(reaches(commentVersions({ record_id: "record-1" }, "comment-1").queryKey)).toBe(true);
    expect(reaches(commentList({ record_id: "record-1" }).queryKey)).toBe(false);
  });

  it("leaves a case's page, its comments, and its previews to the store after a comment", () => {
    const marked = invalidationsFor(message("comment.created"));
    const reaches = (read: QueryKey) => marked.some((key) => partialMatchKey(read, key));
    expect(reaches(commentVersions({ case_id: caseId }, "comment-1").queryKey)).toBe(true);
    expect(reaches(keys.caseDetail(caseId))).toBe(false);
    expect(reaches(commentList({ case_id: caseId }).queryKey)).toBe(false);
    expect(reaches(keys.casePreview(caseId, "decide", { outcome: "Approve" }))).toBe(false);
  });

  /** A record's change leaves every open confirmation where it is. */
  it.each([["record.updated", false]] as const)(
    "%s reads the case and its lists again, not its previews",
    (type, scoped) => {
      const marked = invalidationsFor(message(type, scoped));
      const reaches = (read: QueryKey) => marked.some((key) => partialMatchKey(read, key));
      expect(reaches(keys.caseDetail(caseId))).toBe(true);
      expect(reaches(keys.list("history", { case_id: caseId }, "pages"))).toBe(true);
      expect(reaches(keys.casePreview(caseId, "decide", { outcome: "Approve" }))).toBe(false);
      // A change to the case itself asks them again.
      const applied = invalidationsFor(message("case.command_applied"));
      expect(
        applied.some((key) => partialMatchKey(keys.casePreview(caseId, "decide", {}), key)),
      ).toBe(true);
    },
  );

  it("marks nothing for a case it does not name", () => {
    expect(invalidationsFor(message("comment.created", false))).toEqual([]);
  });

  it("reaches a comment's earlier bodies, and leaves the case lists to the store", () => {
    const marked = invalidationsFor(message("comment.created"));
    const reaches = (read: QueryKey) => marked.some((key) => partialMatchKey(read, key));
    expect(reaches(keys.underCase(caseId, "comment-versions"))).toBe(true);
    expect(reaches(keys.list("cases", { project_id: projectId, limit: 50 }, "pages"))).toBe(false);
  });

  /**
   * A Draft an outside client or the assistant made, edited, sent, discarded, or set aside reaches
   * the reader's open My work, palette, and case at once (Claude's realtime `tool_approval_dismiss`
   * resolves a pending card by its id in every open client): the Drafts lists, the case's own
   * "Your draft" line among them, and the Draft's page.
   */
  it("draft.changed reaches every list of the reader's Drafts and the Draft's own page", () => {
    expect(eventTypes).toContain("draft.changed");
    const marked = invalidationsFor(message("draft.changed"));
    const reaches = (read: QueryKey) => marked.some((key) => partialMatchKey(read, key));
    expect(reaches(openDrafts.queryKey)).toBe(true);
    expect(reaches(caseDrafts(caseId).queryKey)).toBe(true);
    expect(reaches(draftOptions(subject).queryKey)).toBe(true);
    expect(reaches(draftOptions("another-draft").queryKey)).toBe(false);
  });

  it("marks nothing for a type this tab does not know", () => {
    const unknown = {
      ...message("comment.created"),
      type: "case.renamed",
    } as unknown as EventMessage;
    expect(invalidationsFor(unknown)).toEqual([]);
  });

  it("reads again who else keeps a draft of a definition when one starts or ends (AU-11)", () => {
    expect(
      invalidationsFor({
        type: "version_draft.changed",
        kind: "form",
        definition_id: "f1",
        actor_id: "a1",
        occurred_at: "2026-10-12T10:00:00.000Z",
      }),
    ).toEqual([keys.lists("version-drafts", { form_id: "f1" })]);
    expect(
      invalidationsFor({
        type: "unsent_text.changed",
        case_id: null,
        record_id: null,
        policy_id: "y1",
        place: "version",
        occurred_at: "2026-10-12T10:00:00.000Z",
      }),
    ).toEqual([keys.lists("unsent", { policy_id: "y1" })]);
  });

  it("reads again the place of the reader's own unsent words another device changed", () => {
    const changed = (subject: { case_id: string | null; record_id: string | null }) =>
      invalidationsFor({
        type: "unsent_text.changed",
        ...subject,
        place: "comment",
        occurred_at: "2026-10-12T10:00:00.000Z",
      });
    expect(changed({ case_id: "c1", record_id: null })).toEqual([
      keys.lists("unsent", { case_id: "c1" }),
    ]);
    expect(changed({ case_id: null, record_id: "r1" })).toEqual([
      keys.lists("unsent", { record_id: "r1" }),
    ]);
  });

  it("reads again the reader's own list preferences another page of theirs changed", () => {
    expect(
      invalidationsFor({
        type: "view_preference.changed",
        project_id: "p1",
        view_key: "builtin:active",
        occurred_at: "2026-10-15T10:00:00.000Z",
      }),
    ).toEqual([keys.viewPreferences("p1")]);
  });

  it("marks nothing for a heartbeat or a reset, which the stream handles itself", () => {
    expect(
      invalidationsFor({ type: "heartbeat", occurred_at: "2026-09-27T10:00:00.000Z" }),
    ).toEqual([]);
    expect(invalidationsFor({ type: "reset", occurred_at: "2026-09-27T10:00:00.000Z" })).toEqual(
      [],
    );
  });
});

describe("streamUrl", () => {
  it("opens at the newest event without a cursor, and after the cursor with one", () => {
    expect(streamUrl(undefined)).toBe("/api/v1/events/stream");
    expect(streamUrl("1207")).toBe("/api/v1/events/stream?after=1207");
  });
});

/** The browser's EventSource, driven by the test. */
class FakeSource {
  static readonly CLOSED = 2;
  static opened: FakeSource[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string; lastEventId: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly listeners = new Map<string, (event: { data: string; lastEventId: string }) => void>();
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSource.opened.push(this);
  }
  addEventListener(name: string, listener: (event: { data: string; lastEventId: string }) => void) {
    this.listeners.set(name, listener);
  }
  /** A message as the server sends it, with the cursor as its id. */
  send(data: unknown, lastEventId: string) {
    this.onmessage?.({ data: JSON.stringify(data), lastEventId });
  }
  close() {
    this.readyState = FakeSource.CLOSED;
  }
}

describe("subscribeToEvents", () => {
  afterEach(() => {
    vi.useRealTimers();
    FakeSource.opened = [];
  });

  it("reads again what was read before each open, applies each event, and ignores a heartbeat", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeSource);
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const statuses: StreamStatus[] = [];
    const close = subscribeToEvents(queryClient, (status) => statuses.push(status));
    const first = FakeSource.opened[0] as FakeSource;
    expect(first.url).toBe("/api/v1/events/stream");

    first.onopen?.();
    // A read made before the stream opened may have missed an event, so it is read again.
    expect(invalidate).toHaveBeenCalledWith(
      { predicate: expect.any(Function) },
      { cancelRefetch: false },
    );
    invalidate.mockClear();
    first.send({ type: "heartbeat", occurred_at: "" }, "40");
    expect(invalidate).not.toHaveBeenCalled();
    // A burst is marked stale once, after it, and cancels no refetch already running.
    first.send(message("evidence.added"), "41");
    first.send(message("case.command_applied"), "42");
    expect(invalidate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    for (const queryKey of [...caseChanged, previews])
      expect(invalidate).toHaveBeenCalledWith({ queryKey }, { cancelRefetch: false });
    // Each read once, though both events name the case.
    const named = (queryKey: QueryKey) =>
      invalidate.mock.calls.filter(
        ([filter]) => JSON.stringify(filter?.queryKey) === JSON.stringify(queryKey),
      );
    expect(named(theCase)).toHaveLength(1);

    // A refused stream is not reopened by the browser, so the client does it.
    first.readyState = FakeSource.CLOSED;
    first.onerror?.();
    expect(statuses).toEqual(["open", "down"]);
    // The session is read again, in case it ended.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: sessionOptions.queryKey });
    await vi.advanceTimersByTimeAsync(1_000);
    // It resumes after the last id it was sent, so nothing is read again.
    const second = FakeSource.opened[1] as FakeSource;
    expect(second.url).toBe("/api/v1/events/stream?after=42");
    invalidate.mockClear();
    second.onopen?.();
    expect(invalidate).not.toHaveBeenCalled();
    expect(statuses).toEqual(["open", "down", "open"]);
    close();
  });

  it.each(["member.changed", "role_grant.changed"] as const)(
    "%s reads every case's readers again, and nothing else under a case",
    async (type) => {
      vi.useFakeTimers();
      vi.stubGlobal("EventSource", FakeSource);
      const queryClient = new QueryClient();
      const readers = readerList(projectId, caseId).queryKey;
      const caseHistory = keys.list("history", { case_id: caseId }, "pages");
      for (const key of [readers, caseHistory]) queryClient.setQueryData(key, { items: [] });
      const close = subscribeToEvents(queryClient, () => {});
      const first = FakeSource.opened[0] as FakeSource;
      first.send(message(type, false), "50");
      await vi.advanceTimersByTimeAsync(FLUSH_MS);
      expect(queryClient.getQueryState(readers)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(caseHistory)?.isInvalidated).toBe(false);
      close();
    },
  );

  it.each(["member.changed", "role_grant.changed"] as const)(
    "%s, a grant given or taken, reads the case lists again, whose rows say who may remind",
    async (type) => {
      vi.useFakeTimers();
      vi.stubGlobal("EventSource", FakeSource);
      const queryClient = new QueryClient();
      queryClient.setQueryData(caseListPages, { pages: [], pageParams: [] });
      const close = subscribeToEvents(queryClient, () => {});
      const first = FakeSource.opened[0] as FakeSource;
      first.send(message(type, false), "50");
      await vi.advanceTimersByTimeAsync(FLUSH_MS);
      expect(queryClient.getQueryState(caseListPages)?.isInvalidated).toBe(true);
      close();
    },
  );

  it("an event during a read in flight reads again once it lands", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeSource);
    const queryClient = new QueryClient();
    // The case's page is shown, and its read is on its way when the event names it.
    let land: (value: string) => void = () => {};
    const queryFn = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          land = resolve;
        }),
    );
    const shown = new QueryObserver(queryClient, {
      queryKey: keys.caseDetail(caseId),
      queryFn,
      staleTime: Number.POSITIVE_INFINITY,
    });
    const unsubscribe = shown.subscribe(() => {});
    expect(queryFn).toHaveBeenCalledTimes(1);
    const close = subscribeToEvents(queryClient, () => {});
    (FakeSource.opened[0] as FakeSource).send(message("evidence.added"), "60");
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
    // The read in flight began before the event, so what it answers may not hold it.
    land("as before the event");
    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(2);
    land("as after the event");
    await vi.advanceTimersByTimeAsync(0);
    expect(queryFn).toHaveBeenCalledTimes(2);
    unsubscribe();
    close();
  });

  it("an event during a read paused offline reads again once it lands", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeSource);
    const queryClient = new QueryClient();
    // Mounted, as the app's provider mounts it, so coming back online resumes a paused read.
    queryClient.mount();
    onlineManager.setOnline(false);
    try {
      let land: (value: string) => void = () => {};
      const queryFn = vi.fn(
        () =>
          new Promise<string>((resolve) => {
            land = resolve;
          }),
      );
      const shown = new QueryObserver(queryClient, {
        queryKey: keys.caseDetail(caseId),
        queryFn,
        staleTime: Number.POSITIVE_INFINITY,
      });
      const unsubscribe = shown.subscribe(() => {});
      expect(queryClient.getQueryState(keys.caseDetail(caseId))?.fetchStatus).toBe("paused");
      const close = subscribeToEvents(queryClient, () => {});
      (FakeSource.opened[0] as FakeSource).send(message("evidence.added"), "60");
      await vi.advanceTimersByTimeAsync(FLUSH_MS);
      // Back online, the paused read goes on and lands; it is read once more after, as one in
      // flight is (web-5b2 review).
      onlineManager.setOnline(true);
      await vi.advanceTimersByTimeAsync(0);
      land("as it lands");
      await vi.advanceTimersByTimeAsync(0);
      expect(queryFn).toHaveBeenCalledTimes(2);
      land("read again");
      await vi.advanceTimersByTimeAsync(0);
      expect(queryFn).toHaveBeenCalledTimes(2);
      unsubscribe();
      close();
    } finally {
      onlineManager.setOnline(true);
      queryClient.unmount();
    }
  });

  it("reads everything again on a reset, and resumes after the reset's id", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeSource);
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const close = subscribeToEvents(queryClient, () => {});
    const first = FakeSource.opened[0] as FakeSource;
    first.onopen?.();
    first.send({ type: "heartbeat", occurred_at: "" }, "9");
    invalidate.mockClear();
    first.listeners.get("reset")?.({ data: JSON.stringify({ type: "reset" }), lastEventId: "120" });
    expect(invalidate).toHaveBeenCalledWith(
      { predicate: expect.any(Function) },
      { cancelRefetch: false },
    );
    first.readyState = FakeSource.CLOSED;
    first.onerror?.();
    await vi.advanceTimersByTimeAsync(1_000);
    expect((FakeSource.opened[1] as FakeSource).url).toBe("/api/v1/events/stream?after=120");
    close();
  });

  it("leaves a dropped stream to the browser, which resumes it once it was sent an id", () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeSource);
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const close = subscribeToEvents(queryClient, () => {});
    const first = FakeSource.opened[0] as FakeSource;
    first.onopen?.();
    first.send({ type: "heartbeat", occurred_at: "" }, "7");
    first.onerror?.();
    invalidate.mockClear();
    // The browser sent `Last-Event-ID: 7`, so the server resumed.
    first.onopen?.();
    expect(invalidate).not.toHaveBeenCalled();
    close();
  });

  it("leaves a dropped stream to the browser, and reads again once it reconnects", () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeSource);
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const statuses: StreamStatus[] = [];
    const close = subscribeToEvents(queryClient, (status) => statuses.push(status));
    const first = FakeSource.opened[0] as FakeSource;
    first.onopen?.();
    first.onerror?.();
    expect(statuses).toEqual(["open", "down"]);
    expect(FakeSource.opened).toHaveLength(1);
    invalidate.mockClear();
    first.onopen?.();
    expect(invalidate).toHaveBeenCalledWith(
      { predicate: expect.any(Function) },
      { cancelRefetch: false },
    );
    close();
  });

  it("reopens a stream that falls silent, after a pause that grows until one opens", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeSource);
    const close = subscribeToEvents(new QueryClient(), () => {});
    await vi.advanceTimersByTimeAsync(45_000);
    expect((FakeSource.opened[0] as FakeSource).readyState).toBe(FakeSource.CLOSED);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeSource.opened).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(45_000 + 4_999);
    expect(FakeSource.opened).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSource.opened).toHaveLength(3);
    (FakeSource.opened[2] as FakeSource).onopen?.();
    await vi.advanceTimersByTimeAsync(45_000 + 1_000);
    expect(FakeSource.opened).toHaveLength(4);
    close();
  });
});
