// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type EventMessage, eventTypes } from "@ofrecord/schemas";
import { partialMatchKey, type Query } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { defineCollection } from "./collections";
import { filtersFor, invalidationsFor } from "./events";
import {
  type Freshness,
  type KeyFilters,
  keys,
  readFreshness,
  staleTimeOf,
  type Table,
  tableFreshness,
} from "./keys";
import { sessionOptions } from "./session";
import { caseSearchOptions, packageList, projectCounts } from "./tables";

/**
 * Every read is kept fresh by an event, by the client store, or by a timer named with why
 * (docs/client-architecture.md, Freshness comes from the server): each read has an entry in
 * keys.ts, each event an `event` entry names makes that read stale, and each timed read's site
 * takes its number from its entry. Whether an entry names every event that changes its read, and
 * whether a `store`, `static` or `asked` entry holds, is the review's to judge.
 */

const caseId = "case-1";
const projectId = "project-1";
const subject = "subject-1";

/** One message of a stored event's type, as events.test.ts builds them. */
const row = (type: (typeof eventTypes)[number], payload = {}): EventMessage => ({
  id: "event-1",
  sync_id: "41",
  type,
  subject_id: subject,
  project_id: projectId,
  case_id: caseId,
  occurred_at: "2026-09-27T10:00:00.000Z",
  payload,
});
const at = "2026-09-27T10:00:00.000Z";
/** Every message of each type the stream sends, a definition's of each kind. */
const messages: EventMessage[] = [
  ...eventTypes.map((type) => row(type)),
  ...["process", "form", "policy", "object", "attribute"].map((kind) =>
    row("definition.changed", { kind }),
  ),
  row("notification.created", { kind: "self_reminder" }),
  { type: "unsent_text.changed", case_id: caseId, record_id: null, place: "p", occurred_at: at },
  { type: "view_preference.changed", project_id: projectId, view_key: "v", occurred_at: at },
  {
    type: "version_draft.changed",
    kind: "process",
    definition_id: subject,
    actor_id: "actor-1",
    occurred_at: at,
  },
];

const project = { project_id: projectId };
const onCase = { project_id: projectId, case_id: caseId };

/** A key of each table's read, built with the parameters its read names. */
const tableReads: Record<Table, readonly unknown[]> = {
  actors: keys.list("actors", { limit: 200 }, "all"),
  assignments: keys.list("assignments", {}, "pages"),
  "attribute-uses": keys.list("attribute-uses", { object_id: "o" }, "all"),
  attributes: keys.list("attributes", { object_id: "o", limit: 200 }, "all"),
  "audit-events": keys.list("audit-events", {}, "pages"),
  "audit-package": keys.lists("audit-package", { audit_package_id: subject }),
  "audit-packages": packageList(projectId, caseId).queryKey,
  "audit-views": keys.list("audit-views", { limit: 200 }, "all"),
  "case-readers": keys.list("case-readers", { ...onCase, limit: 200 }, "all"),
  "case-values": keys.list("case-values", project, "all"),
  "case-search": caseSearchOptions("a", 10).queryKey,
  cases: keys.list("cases", project, "pages"),
  "cited-by": keys.list("cited-by", { target_kind: "page_block", target_id: "x" }, "pages"),
  "comment-resolutions": keys.list("comment-resolutions", { case_id: caseId }, "all"),
  "comment-versions": keys.list("comment-versions", { case_id: caseId, comment_id: "c" }, "all"),
  comments: keys.list("comments", { case_id: caseId }, "all"),
  connections: keys.lists("connections"),
  delegations: keys.list("delegations", { limit: 200 }, "all"),
  "document-types": keys.list("document-types", { limit: 200 }, "all"),
  drafts: keys.lists("drafts", { status: "open" }),
  export: keys.lists("export", { export_id: subject }),
  exports: keys.lists("exports"),
  "form-versions": keys.lists("form-versions", { form_id: "f", check: {}, base: null }),
  forms: keys.list("forms", { ...project, limit: 200 }, "all"),
  history: keys.list("history", onCase, "pages"),
  "hold-choices": keys.list("hold-choices", {}, "all"),
  imports: keys.lists("imports", { import_id: subject }),
  inbox: keys.list("inbox", {}, "pages"),
  "inbox-reminders": keys.lists("inbox-reminders"),
  "inbox-standings": keys.lists("inbox-standings", { notice_ids: ["n"] }),
  installations: keys.list("installations", { include_uninstalled: true }, "all"),
  "legal-holds": keys.list("legal-holds", {}, "all"),
  meetings: keys.lists("meetings"),
  members: keys.list("members", { limit: 200 }, "all"),
  "my-reminders": keys.lists("my-reminders"),
  "oauth-clients": keys.lists("oauth-clients"),
  objects: keys.list("objects", { ...project, limit: 200 }, "all"),
  "organization-processes": keys.list("organization-processes", { limit: 200 }, "all"),
  "page-revisions": keys.list("page-revisions", { ...onCase, page_id: "pg" }, "pages"),
  pages: keys.list("pages", onCase, "all"),
  participants: keys.list("participants", { status: "any", limit: 200 }, "all"),
  "permission-rules": keys.lists("permission-rules"),
  policies: keys.list("policies", { ...project, limit: 200 }, "all"),
  "process-versions": keys.lists("process-versions", { ...project, compare: ["a", "b"] }),
  processes: keys.list("processes", { ...project, limit: 200 }, "all"),
  "project-counts": projectCounts.queryKey,
  projects: keys.list("projects", { include_archived: true, limit: 200 }, "all"),
  "record-cases": keys.list("record-cases", { record_id: subject }, "pages"),
  "record-history": keys.list("record-history", { record_id: subject }, "pages"),
  "record-search": keys.list("record-search", { ...project, q: "a" }, "all"),
  "record-values": keys.list("record-values", { object_id: "o" }, "all"),
  records: keys.list("records", { object_id: "o", limit: 50 }, "pages"),
  "role-grants": keys.list("role-grants", { limit: 200 }, "all"),
  roles: keys.list("roles", { limit: 200 }, "all"),
  "sign-in-settings": keys.lists("sign-in-settings"),
  templates: keys.list("templates", project, "all"),
  "transcript-segments": keys.lists("transcript-segments", { meeting_id: subject }),
  unsent: keys.lists("unsent", { case_id: caseId }),
  "version-drafts": keys.lists("version-drafts", { process_id: subject }),
  "view-shown": keys.lists("view-shown", { ...project, view: "following" }),
  views: keys.list("views", project, "all"),
  "webhook-deliveries": keys.list("webhook-deliveries", { webhook_id: "w" }, "all"),
  webhooks: keys.list("webhooks", {}, "all"),
  "work-signals": keys.lists("work-signals", { assignment_ids: ["a"] }),
};

/** A key of each other read, by the factory that builds it. */
const factoryReads: Record<keyof typeof readFreshness, readonly unknown[]> = {
  session: keys.session(),
  draft: keys.draft(subject),
  everyDraft: keys.everyDraft(),
  explain: keys.explain({ operation: "start-case" }),
  everyExplain: keys.everyExplain(),
  everyCase: keys.everyCase(),
  case: keys.case(caseId),
  caseDetail: keys.caseDetail(caseId),
  underCase: keys.underCase(caseId, "history"),
  casePreviews: keys.casePreviews(caseId),
  casePreview: keys.casePreview(caseId, "decide", {}),
  returnCandidates: keys.returnCandidates(caseId, "r", undefined, 1),
  recordsPreview: keys.recordsPreview({}),
  startPreview: keys.startPreview(projectId, {}),
  assignment: keys.assignment(caseId, "a"),
  process: keys.process(projectId, "p"),
  processCheck: keys.processCheck(projectId, "p", {}, null),
  unfilteredCount: keys.unfilteredCount("list-cases", project),
  everyUnfilteredCount: keys.everyUnfilteredCount(),
  startChecklist: keys.startChecklist(),
  inboxCount: keys.inboxCount(),
  administration: keys.lists("members"),
  permissionRules: keys.lists("permission-rules"),
  memberRemoval: keys.memberRemoval("m"),
  memberHistory: keys.memberHistory("a"),
  meta: keys.meta(),
  conversations: keys.conversations({ case_id: caseId }),
  organizationSettings: keys.organizationSettings(),
  joinDomains: keys.joinDomains(),
  waitingOnRoles: keys.waitingOnRoles(project),
  everyWaitingOnRoles: keys.everyWaitingOnRoles(),
  insight: keys.insight(projectId, {}),
  subjectList: keys.subjectList(projectId, "list-decisions", {}),
  viewPreferences: keys.viewPreferences(projectId),
  viewTabs: keys.viewTabs(projectId, {}),
  notificationPreferences: keys.notificationPreferences(),
  favoriteViews: keys.favoriteViews(),
  viewSubscriptions: keys.viewSubscriptions(projectId),
  viewReaches: keys.viewReaches(projectId),
  viewReach: keys.viewReach(projectId, "v"),
  chatIdentities: keys.chatIdentities(),
  chatWorkspaces: keys.chatWorkspaces(),
  briefs: keys.briefs(caseId),
  brief: keys.brief(caseId, null, null),
  outlines: keys.outlines("pv"),
  context: keys.context(caseId),
  everyContext: keys.everyContext(),
  pages: keys.pages(caseId),
  pageList: keys.pageList(caseId),
  page: keys.page(caseId, "pg"),
  pageRevisions: keys.pageRevisions(caseId, "pg"),
  pageRevision: keys.pageRevision(caseId, "pg", "r"),
  referenceTargets: keys.referenceTargets(caseId, { q: "" }),
  citedBy: keys.citedBy("page_block", "x"),
  everyCitedBy: keys.everyCitedBy(),
  unlinkedMentions: keys.unlinkedMentions(caseId, "h"),
  meeting: keys.meeting(subject),
  transcript: keys.transcript(subject),
  personalNotes: keys.personalNotes(subject),
  platformSummaries: keys.platformSummaries(subject),
  calendarConnections: keys.calendarConnections(),
  contextAccounts: keys.contextAccounts(),
  calendarEvents: keys.calendarEvents(caseId),
  documentFile: keys.documentFile("d"),
  textRendition: keys.textRendition("d"),
};

const entries: [string, Freshness, readonly unknown[]][] = [
  ...Object.entries(tableFreshness).map(
    ([table, entry]): [string, Freshness, readonly unknown[]] => [
      `table ${table}`,
      entry,
      tableReads[table as Table],
    ],
  ),
  ...Object.entries(readFreshness).map(([name, entry]): [string, Freshness, readonly unknown[]] => [
    `keys.${name}`,
    entry,
    factoryReads[name as keyof typeof readFreshness],
  ]),
];

/** Whether a filter `filtersFor` names reaches `key`. */
const filterReaches = (filter: KeyFilters, key: readonly unknown[]) =>
  partialMatchKey(key, filter.queryKey) &&
  (filter.predicate?.({ queryKey: key } as unknown as Query) ?? true);

/** The event types whose messages make `key` stale, by a key or by a filter. */
const reaching = (key: readonly unknown[]) =>
  new Set(
    messages
      .filter(
        (message) =>
          invalidationsFor(message).some((stale) => partialMatchKey(key, stale)) ||
          filtersFor(message).some((filter) => filterReaches(filter, key)),
      )
      .map((message) => message.type),
  );

/** The source of src, less its tests, stories, and keys.ts, by file. */
function sources(): string[] {
  const src = join(import.meta.dirname, "..");
  return readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.(test|stories)\.tsx?$/.test(file))
    .filter((file) => file !== join("lib", "keys.ts"))
    .map((file) => readFileSync(join(src, file), "utf8"));
}

/** The tables src names in a key, a collection, or a read under a table. */
function tablesNamed(): Set<string> {
  const named = new Set<string>();
  for (const text of sources())
    for (const [, table] of text.matchAll(
      /(?:keys\.lists?|defineCollection|readUnder)\(\s*"([a-z-]+)"/g,
    ))
      named.add(table as string);
  return named;
}

/**
 * Whether src takes a timed entry's number from the table: a factory's site names its entry, and a
 * table's either names its entry or reads through `readUnder` or `defineCollection`, which spread
 * it. It shows a site that names its own number or none; not which of several sites forgot it.
 */
function takesItsNumber(name: string): boolean {
  const text = sources().join("\n");
  const [kind, table] = name.split(" ");
  if (kind === "table")
    return (
      text.includes(`tableFreshness["${table}"]`) ||
      text.includes(`tableFreshness.${table}`) ||
      new RegExp(`(?:readUnder|defineCollection)\\(\\s*"${table}"`).test(text)
    );
  return new RegExp(`readFreshness\\.${name.slice("keys.".length)}\\b`).test(text);
}

describe("freshness", () => {
  it("every key factory is kept fresh by an event or names its timer", () => {
    const factories = Object.keys(keys).filter((name) => name !== "lists" && name !== "list");
    expect(Object.keys(readFreshness).sort()).toEqual(factories.sort());
    expect([...tablesNamed()].filter((table) => !(table in tableFreshness))).toEqual([]);
    const unreached = entries.flatMap(([name, entry, key]) => {
      if (entry.kind !== "event") return [];
      const by = reaching(key);
      return entry.events.filter((type) => !by.has(type)).map((type) => `${name}: ${type}`);
    });
    expect(unreached).toEqual([]);
    for (const [, entry] of entries)
      if (entry.kind === "timer") expect(entry.ms).toBeGreaterThan(0);
  });

  it("a table with no freshness entry cannot be keyed or read", () => {
    // Never called: the compiler is the test. Should `Table` widen to any string, these lines
    // stop being errors and typecheck fails on the unused directives (DECISIONS.md, 2026-11-06).
    const unnamed = () => {
      // @ts-expect-error: a table with no entry in tableFreshness cannot be keyed.
      keys.lists("no-such-table");
      // @ts-expect-error: nor listed.
      keys.list("no-such-table", {}, "all");
      // @ts-expect-error: nor read as a collection, which spreads the same entry.
      defineCollection("no-such-table", "list-roles");
    };
    expect(unnamed).toBeTypeOf("function");
  });

  it("reads the session again on a member's, a grant's, a Role's or the Organization's change, and on the reader's own preferences changed elsewhere, with no timer", () => {
    const events = [
      "member.changed",
      "role_grant.changed",
      "role.changed",
      "organization.changed",
      "preferences.changed",
    ] as const;
    expect(readFreshness.session).toEqual({ kind: "event", events });
    expect(sessionOptions.staleTime).toBeUndefined();
    const session = keys.session();
    for (const type of events) expect(reaching(session)).toContain(type);
  });

  it("reads a search of cases again a minute old, since no case's event names a search", () => {
    expect(caseSearchOptions("a", 10).staleTime).toBe(60_000);
  });

  it("reads how busy each project is again a minute old, since no event names the counts", () => {
    expect(projectCounts.staleTime).toBe(60_000);
  });

  it("a rule's, a mode's, a member's or a grant's change reads every explanation again", () => {
    const explanation = keys.explain({ operation: "start-case", channel: "mcp" });
    for (const written of [keys.permissionRules(), keys.administration()])
      expect(written.some((stale) => partialMatchKey(explanation, stale))).toBe(true);
  });

  it("every read a timer keeps takes its number from its entry", () => {
    const timed = entries.filter(([, entry]) => staleTimeOf(entry).staleTime !== undefined);
    expect(timed.map(([name]) => name).filter((name) => !takesItsNumber(name))).toEqual([]);
  });

  it("polls no read: a background job's end is an event (quality web-5b, A-5)", () => {
    const kinds = new Set<string>(entries.map(([, entry]) => entry.kind));
    expect(kinds).not.toContain("polled");
    for (const name of ["table audit-package", "table export", "table exports", "table imports"])
      expect(entries.find(([read]) => read === name)?.[1].kind).toBe("event");
    expect(readFreshness.brief.events).toContain("brief.changed");
  });
});
