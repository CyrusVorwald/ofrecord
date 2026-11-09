import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  alsoSaid,
  anchorOf,
  filtered,
  formatSnooze,
  type InboxNotice,
  type InboxRow,
  inboxKeeps,
  inboxParams,
  isReminders,
  listKeyOf,
  newestOf,
  nextRow,
  noFilters,
  orderInbox,
  owedOf,
  remindersSummary,
  remindersTitle,
  remindersWords,
  requirementOf,
  snapshotRead,
  snoozeOptions,
  stableRows,
  standingWords,
  unreadIn,
  validateInboxSearch,
} from "./inbox";

const notice = (over: Partial<InboxNotice> = {}): InboxNotice => ({
  id: "n1",
  kind: "mentioned",
  created_at: "2026-10-10T10:00:00.000Z",
  unread: true,
  actor: { id: "a1", name: "Riley Requester", kind: "member" },
  reason: "Riley Requester mentioned you: is this right?",
  excerpt: "is this right?",
  comment_id: null,
  requirement: null,
  assignment_id: null,
  outcome: null,
  export: null,
  ...over,
});

const GROUP = "case:019a0000-0000-7000-8000-000000000001";
const row = (id: string, over: Partial<InboxRow> = {}): InboxRow => ({
  id,
  case: {
    id: "c1",
    project_id: "p1",
    number: 1,
    title: "Atlas Fleet Services",
    process_name: "Purchase request",
    state: "active",
    overdue: false,
  },
  main: notice(),
  others: [],
  unread: true,
  done: false,
  snoozed_until: null,
  moved_to_inbox_at: "2026-10-10T10:00:00.000Z",
  marked_unread_at: null,
  ...over,
});

describe("the Inbox's search", () => {
  it("keeps what it may be and drops the rest", () => {
    expect(
      validateInboxSearch({
        group: GROUP,
        kind: "mentioned",
        from: "a1",
        unread: "1",
        oldest: "true",
        snoozed: "nope",
        order: "sideways",
      }),
    ).toEqual({ group: GROUP, kind: "mentioned", from: "a1", unread: true, oldest: true });
    expect(validateInboxSearch({ group: "nope", kind: "digest" })).toEqual({});
  });

  it("keeps a document open only beside a row chosen", () => {
    expect(validateInboxSearch({ group: GROUP, file: "e1" })).toEqual({ group: GROUP, file: "e1" });
    expect(validateInboxSearch({ file: "e1" })).toEqual({});
    expect(validateInboxSearch({ group: GROUP, file: "" })).toEqual({ group: GROUP });
  });

  it("keeps the Draft the pane's decision opened with only beside a row chosen", () => {
    expect(validateInboxSearch({ group: GROUP, draft: "d1" })).toEqual({
      group: GROUP,
      draft: "d1",
    });
    expect(validateInboxSearch({ draft: "d1" })).toEqual({});
  });

  it("reads the server's list from it, and the same list for the same choices", () => {
    expect(inboxParams({ unread: true, oldest: true, snoozed: true, kind: "decided" })).toEqual({
      unread_only: true,
      order: "oldest",
      snoozed: "include",
      kinds: ["decided"],
      limit: 50,
    });
    expect(listKeyOf({ group: GROUP, unread: true })).toBe(listKeyOf({ unread: true }));
    expect(listKeyOf({ unread: true })).not.toBe(listKeyOf({}));
  });

  it("clears every filter that filtered reads, and nothing else", () => {
    expect(filtered(noFilters)).toBe(false);
    const set = { kind: "mentioned", from: "a1", process: "pr1" } as const;
    for (const [k, value] of Object.entries(set)) expect(filtered({ [k]: value })).toBe(true);
    expect(Object.keys(noFilters).sort()).toEqual(Object.keys(set).sort());
    expect(filtered({ ...set, ...noFilters })).toBe(false);
  });
});

describe("which rows the store keeps in a list", () => {
  it("drops a Done row, and a snoozed one unless snoozed rows are shown", () => {
    expect(inboxKeeps({}, row(GROUP))).toBe(true);
    expect(inboxKeeps({}, row(GROUP, { done: true }))).toBe(false);
    const snoozed = row(GROUP, { snoozed_until: "2026-10-11T09:00:00.000Z" });
    expect(inboxKeeps({}, snoozed)).toBe(false);
    expect(inboxKeeps({ snoozed: "include" }, snoozed)).toBe(true);
    expect(inboxKeeps({ snoozed: "only" }, row(GROUP))).toBe(false);
  });

  it("judges the kind and who caused it by every notice of the row", () => {
    const two = row(GROUP, { others: [notice({ kind: "decided", actor: null })] });
    expect(inboxKeeps({ kinds: ["decided"] }, two)).toBe(true);
    expect(inboxKeeps({ kinds: ["overdue"] }, two)).toBe(false);
    expect(inboxKeeps({ from_actor_id: "a1" }, two)).toBe(true);
    expect(inboxKeeps({ from_actor_id: "a2" }, two)).toBe(false);
  });
});

describe("the order shown", () => {
  const older = row("a", { moved_to_inbox_at: "2026-10-09T00:00:00.000Z", unread: false });
  const newer = row("b", { moved_to_inbox_at: "2026-10-10T00:00:00.000Z" });

  it("is newest first, oldest first when asked, and unread first by the state first seen", () => {
    expect(orderInbox([older, newer], {}).map((r) => r.id)).toEqual(["b", "a"]);
    expect(orderInbox([newer, older], { oldest: true }).map((r) => r.id)).toEqual(["a", "b"]);
    const seen = new Map([
      ["a", true],
      ["b", false],
    ]);
    expect(
      orderInbox([older, newer], { unread_first: true }, (r) => seen.get(r.id) ?? r.unread).map(
        (r) => r.id,
      ),
    ).toEqual(["a", "b"]);
  });

  it("breaks a tie on when rows came in by id in code-unit order, never by locale", () => {
    // Synthetic ids: real UUIDv7 ids are lowercase hex, on which both orders agree.
    const upper = row("B", {});
    const lower = row("a", {});
    expect(orderInbox([lower, upper], {}).map((r) => r.id)).toEqual(["B", "a"]);
  });

  it("holds a row read since it was first seen in an unread-only list", () => {
    const seen = snapshotRead([newer], new Map()).flags;
    const read = { ...newer, unread: false };
    expect(stableRows([read], true, seen)).toEqual([read]);
    expect(stableRows([read], true, new Map())).toEqual([]);
    expect(stableRows([read], false, new Map())).toEqual([read]);
    // A row first seen stays as first seen.
    expect(snapshotRead([read], seen).flags.get("b")).toBe(true);
    expect(snapshotRead([read], seen).added).toEqual([]);
  });
});

describe("what a row is about", () => {
  it("names its newest notice, its comment, and its requirement", () => {
    const r = row(GROUP, {
      main: notice({ comment_id: "m1" }),
      others: [
        notice({
          id: "n2",
          kind: "decided",
          created_at: "2026-10-10T12:00:00.000Z",
          requirement: { id: "approval", name: "Approval" },
        }),
      ],
    });
    expect(newestOf(r)).toBe("2026-10-10T12:00:00.000Z");
    expect(anchorOf(r)).toBe("m1");
    expect(requirementOf(r)).toBe("approval");
    expect(anchorOf(row(GROUP))).toBeUndefined();
  });

  it("counts the unread groups a write moves, not snoozed ones", () => {
    expect(
      unreadIn([
        row("a"),
        row("b", { unread: false }),
        row("c", { snoozed_until: "2026-10-11T09:00:00.000Z" }),
      ]),
    ).toBe(1);
  });

  it("goes on to the next row, else the one before", () => {
    const rows = [row("a"), row("b"), row("c")];
    expect(nextRow(rows, new Set(["b"]))?.id).toBe("c");
    expect(nextRow(rows, new Set(["c"]))?.id).toBe("b");
    expect(nextRow(rows, new Set(["a", "b", "c"]))).toBeUndefined();
  });
});

describe("snooze choices", () => {
  // On the device's own clock: no page pins a zone (review S6).
  beforeEach(() => {
    delete document.documentElement.dataset.timeZone;
  });
  afterEach(() => {
    document.documentElement.dataset.timeZone = "UTC";
  });
  it("offers this evening only while 18:00 is an hour away, and next Monday at 9:00", () => {
    const morning = new Date(2026, 9, 8, 10, 0); // a Thursday
    const ids = snoozeOptions(morning).map((o) => o.id);
    expect(ids).toEqual(["hour", "three-hours", "evening", "tomorrow", "next-week", "month"]);
    const evening = snoozeOptions(new Date(2026, 9, 8, 17, 30)).map((o) => o.id);
    expect(evening).not.toContain("evening");
    const monday = snoozeOptions(morning).find((o) => o.id === "next-week")?.until;
    expect(monday?.getDay()).toBe(1);
    expect(monday?.getHours()).toBe(9);
    const fromMonday = snoozeOptions(new Date(2026, 9, 12, 10, 0)).find(
      (o) => o.id === "next-week",
    );
    expect(fromMonday?.until.getDate()).toBe(19);
  });

  it("says the time alone today, else the day too", () => {
    const now = new Date(2026, 9, 8, 10, 0);
    expect(formatSnooze(new Date(2026, 9, 8, 18, 0), now)).toBe("18:00");
    expect(formatSnooze(new Date(2026, 9, 9, 9, 0), now)).toBe("Fri 9 Oct, 09:00");
  });
});

describe("where an ask stands (wave 7, IW-1, OWN-1)", () => {
  const approval = { id: "approval", name: "Approval" };
  const asked = (id: string) =>
    notice({
      id,
      kind: "assigned",
      requirement: approval,
      reason: "Approval was assigned to you.",
    });
  const standings = {
    mine: { state: "waiting_on_you" as const, sentence: null },
    held: {
      state: "waiting" as const,
      sentence: "Waiting for Quote to be resubmitted.",
    },
    gone: { state: "done" as const, sentence: "No longer waiting on you." },
  };
  it("adds what the ask waits for, or that it no longer waits, never while it still waits on the reader", () => {
    expect(standingWords(asked("mine"), standings)).toBeUndefined();
    expect(standingWords(asked("held"), standings)).toBe("Waiting for Quote to be resubmitted.");
    expect(standingWords(asked("gone"), standings)).toBe("No longer waiting on you.");
    expect(standingWords(notice(), standings)).toBeUndefined();
  });
  it("finds the ask a row told of that is still owed, so Done says it is", () => {
    expect(owedOf(row(GROUP, { others: [asked("mine")] }), standings)?.requirement).toEqual(
      approval,
    );
    expect(owedOf(row(GROUP, { main: asked("gone") }), standings)).toBeUndefined();
  });
});

describe("the folded reminders (IW-2)", () => {
  const reminder = (id: string, assignment: string) =>
    notice({ id, kind: "reminder", assignment_id: assignment });
  const folded = row("reminders:0190a000-0000-7000-8000-000000000001", {
    case: null,
    main: reminder("n1", "a1"),
    // The same ask reminded twice counts once.
    others: [reminder("n2", "a2"), reminder("n3", "a3"), reminder("n4", "a1")],
  });

  it("knows the folded row by its group", () => {
    expect(isReminders(folded)).toBe(true);
    expect(isReminders(row("case:0190a000-0000-7000-8000-000000000001"))).toBe(false);
    expect(validateInboxSearch({ group: folded.id })).toEqual({ group: folded.id });
  });

  it("counts each ask once and, once read, how many still wait on the reader", () => {
    expect(remindersSummary(folded, {})).toEqual({ count: 3, still: undefined });
    const standings = {
      n1: { state: "waiting_on_you" as const, sentence: null },
      n2: { state: "done" as const, sentence: "No longer waiting on you." },
      n3: { state: "waiting_on_you" as const, sentence: null },
    };
    expect(remindersSummary(folded, standings)).toEqual({ count: 3, still: 2 });
  });

  it("words the count and what still waits", () => {
    expect(remindersWords({ count: 3, still: 2 })).toEqual({
      count: "3 reminders",
      still: "2 still wait on you",
    });
    expect(remindersWords({ count: 1, still: 1 })).toEqual({
      count: "1 reminder",
      still: "1 still waits on you",
    });
    expect(remindersWords({ count: 2, still: 0 }).still).toBe("None still waits on you");
    expect(remindersWords({ count: 2, still: undefined }).still).toBeUndefined();
  });
});

describe("what an Inbox row says beside its main notice (daily walkthrough D-6, D-13)", () => {
  const later = (kind: InboxNotice["kind"]) =>
    notice({ id: kind, kind, created_at: "2026-10-10T11:00:00.000Z" });

  it("names what came after a mention that leads its row", () => {
    expect(alsoSaid(row(GROUP, { others: [later("replied")] }))).toBe("1 reply since");
    expect(alsoSaid(row(GROUP, { others: [later("commented")] }))).toBe("1 comment since");
    const two = { ...later("replied"), id: "r2" };
    expect(alsoSaid(row(GROUP, { others: [later("replied"), two, later("commented")] }))).toBe(
      "2 replies, 1 comment since",
    );
    // An earlier reply, or a row a mention does not lead, says nothing more.
    const earlier = notice({ id: "r", kind: "replied", created_at: "2026-10-10T09:00:00.000Z" });
    expect(alsoSaid(row(GROUP, { others: [earlier] }))).toBeUndefined();
    expect(alsoSaid(row(GROUP, { main: later("replied") }))).toBeUndefined();
  });

  it("titles the folded reminders Other reminders while a case's own row reminds too", () => {
    const folded = row("reminders:a1", { case: null, main: notice({ kind: "reminder" }) });
    expect(remindersTitle([folded, row(GROUP)])).toBe("Reminders");
    const own = row(GROUP, { others: [notice({ id: "d", kind: "due_soon" })] });
    expect(remindersTitle([folded, own])).toBe("Other reminders");
  });
});
