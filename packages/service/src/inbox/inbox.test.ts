import type { InboxGroupState, InboxRow, SyncRow } from "@ofrecord/schemas";
import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { newestEventSequence } from "../events.ts";
import { createNotice, createNotices, noticeKey } from "../notifications/index.ts";
import { asSystem } from "../permissions.ts";
import { scopeOf } from "../scope.ts";
import { rows } from "../session/index.ts";
import { lockTx } from "../sql.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  type Person,
  untilWaiting,
} from "../testing/harness.ts";
import { doneCaseGroup, readCaseGroup } from "./state.ts";

/**
 * The inbox (ADR 0012; docs/api-surface.md, Inbox): a person's notices one row per case, their own
 * read, Done, and snoozed state of each, following, and how a decision and a viewing of the case
 * read a row. Its own harness, since each test reads the people's whole inboxes.
 */
describe.skipIf(!hasDatabase())("the inbox", () => {
  let h: Harness;
  let processId: string;
  beforeAll(async () => {
    h = await createHarness();
    ({ processId } = await h.installPurchaseRequest());
  });
  afterAll(async () => {
    await h?.close();
  });

  type Page = { items: InboxRow[]; next_cursor: string | null; total: number | null };
  type Changed = { groups: InboxGroupState[] };
  const list = (person: Person, input: Record<string, unknown> = {}) =>
    h.run<Page>("list-inbox", person, input);
  const keyOf = (caseId: string) => `case:${caseId}`;
  const rowFor = async (person: Person, caseId: string, input: Record<string, unknown> = {}) =>
    (await h.runAll<Page>("list-inbox", person, input))
      .flatMap((p) => p.items)
      .find((r) => r.id === keyOf(caseId));
  const count = async (person: Person) =>
    (await h.run<{ unread: number }>("get-inbox-count", person, {})).unread;
  const write = (op: string, person: Person, input: Record<string, unknown>) =>
    h.run<Changed>(op, person, input);
  const at = (p: Person) => mentionMarkdown(h.people[p].displayName, h.people[p].id);
  const comment = (person: Person, caseId: string, body: string) =>
    h.run<{ id: string }>("create-comment", person, { case_id: caseId, body });

  it("lists a person's notices one row per case, with its case, its reason, and what is unread", async () => {
    const c = await h.submittedPurchase({ vendor: "Listed" });
    const row = await rowFor("reviewer", c.id);
    expect(row).toMatchObject({
      unread: true,
      done: false,
      snoozed_until: null,
      case: { id: c.id, number: c.number, process_name: "Purchase request", state: "active" },
    });
    const all = [row?.main, ...(row?.others ?? [])];
    // Budget review and Legal review ask the reviewer, and the requester's submission was a decision.
    expect(all.map((n) => n?.kind).sort()).toEqual(["assigned", "assigned", "decided"]);
    const budget = all.find((n) => n?.requirement?.id === "budget");
    expect(budget).toMatchObject({
      reason: "Budget review was assigned to you.",
      requirement: { id: "budget", name: "Budget review" },
      actor: { id: h.people.requester.id, kind: "member" },
      unread: true,
    });
    expect(row?.moved_to_inbox_at).toBe(row?.main.created_at);
    // Nobody else reads the reviewer's row.
    expect(await rowFor("admin", c.id)).toBeUndefined();
  });

  it("lists a notice whose email is turned off, and a mention leads its row with its words", async () => {
    await h.run("update-notification-preferences", "reviewer", { modes: { mentioned: "off" } });
    const c = await h.submittedPurchase({ vendor: "Mentioned" });
    const said = await comment("admin", c.id, `${at("reviewer")} can you check the quote?`);
    const row = await rowFor("reviewer", c.id);
    expect(row?.main).toMatchObject({
      kind: "mentioned",
      comment_id: said.id,
      excerpt: "@Rowan Reviewer can you check the quote?",
      reason: `${h.people.admin.displayName} mentioned you: @Rowan Reviewer can you check the quote?`,
    });
    await h.run("update-notification-preferences", "reviewer", { modes: { mentioned: "daily" } });
  });

  it("marks a row read and unread, and counts unread rows", async () => {
    const c = await h.submittedPurchase({ vendor: "Read" });
    const before = await count("reviewer");
    const key = keyOf(c.id);
    const read = await write("mark-inbox-read", "reviewer", { group_keys: [key] });
    expect(read.groups).toMatchObject([{ group_key: key, previous: { read_through: null } }]);
    expect((await rowFor("reviewer", c.id))?.unread).toBe(false);
    expect(await count("reviewer")).toBe(before - 1);
    // Read again, nothing changes.
    expect((await write("mark-inbox-read", "reviewer", { group_keys: [key] })).groups).toEqual([]);
    await write("mark-inbox-unread", "reviewer", { group_keys: [key] });
    const row = await rowFor("reviewer", c.id);
    expect(row?.unread).toBe(true);
    expect(row?.marked_unread_at).toBe(h.clock.now().toISOString());
    expect([row?.main, ...(row?.others ?? [])].every((n) => n?.unread)).toBe(true);
    // A mark up to a time before its notices leaves them unread.
    await write("mark-inbox-read", "reviewer", {
      group_keys: [key],
      through: new Date(h.clock.now().getTime() - 3_600_000).toISOString(),
    });
    expect((await rowFor("reviewer", c.id))?.unread).toBe(true);
    const unreadOnly = await rowFor("reviewer", c.id, { unread_only: true });
    expect(unreadOnly).toBeDefined();
    // Read again, the row is no longer marked unread, as the client shows it at once.
    await write("mark-inbox-read", "reviewer", { group_keys: [key] });
    expect((await rowFor("reviewer", c.id))?.marked_unread_at).toBeNull();
  });

  it("writes one person's inbox in turn, so no write loses another's marks", async () => {
    const c = await h.submittedPurchase({ vendor: "In turn" });
    const key = keyOf(c.id);
    const held = Promise.withResolvers<void>();
    const locked = Promise.withResolvers<void>();
    const holding = h.sql("reviewer", async (tx) => {
      await lockTx(tx, "inbox", h.people.reviewer.id);
      locked.resolve();
      await held.promise;
    });
    await locked.promise;
    const done = write("mark-inbox-done", "reviewer", { group_keys: [key] });
    const read = write("mark-inbox-read", "reviewer", { group_keys: [key] });
    await untilWaiting(h, sql`wait_event_type = 'Lock' AND wait_event = 'advisory'`, 2);
    held.resolve();
    await Promise.all([holding, done, read]);
    const [state] = await h.sql("reviewer", (tx) =>
      rows<{ read_through: Date | null; done_through: Date | null }>(
        tx,
        sql`SELECT read_through, done_through FROM inbox_states WHERE group_key = ${key}`,
      ),
    );
    expect(state?.read_through).not.toBeNull();
    expect(state?.done_through).not.toBeNull();
  });

  it("writes one person's groups of different cases at once, so a bulk decide's decisions never wait on each other", async () => {
    const [a, b] = [
      await h.submittedPurchase({ vendor: "Group A" }),
      await h.submittedPurchase({ vendor: "Group B" }),
    ];
    const held = Promise.withResolvers<void>();
    const written = Promise.withResolvers<void>();
    // One transaction writes case A's group and stays open, as a decision does while it runs on.
    const holding = h.inContext("reviewer", async (ctx) => {
      await readCaseGroup(ctx.tx, scopeOf(ctx), a.id, { sparing: false });
      written.resolve();
      await held.promise;
    });
    await written.promise;
    // Another of the same person's writes case B's group meanwhile: it does not wait.
    await write("mark-inbox-read", "reviewer", { group_keys: [keyOf(b.id)] });
    // A write of case A's own group still takes its turn behind the first.
    const same = write("mark-inbox-done", "reviewer", { group_keys: [keyOf(a.id)] });
    await untilWaiting(h, sql`wait_event_type = 'Lock' AND wait_event = 'advisory'`, 1);
    held.resolve();
    await Promise.all([holding, same]);
  });

  it("marks read and Done a row whose notices are stamped after now", async () => {
    // A clock that ran ahead stamped the notices an hour after the server's now.
    const now = h.clock.now();
    h.clock.set(new Date(now.getTime() + 3_600_000));
    const c = await h.submittedPurchase({ vendor: "Stamped ahead" });
    h.clock.set(now);
    const key = keyOf(c.id);
    expect((await rowFor("reviewer", c.id))?.unread).toBe(true);
    await write("mark-inbox-read", "reviewer", { group_keys: [key] });
    expect((await rowFor("reviewer", c.id))?.unread).toBe(false);
    // Read again, nothing changes: the mark reached the newest notice.
    expect((await write("mark-inbox-read", "reviewer", { group_keys: [key] })).groups).toEqual([]);
    await write("mark-inbox-done", "reviewer", { group_keys: [key] });
    expect(await rowFor("reviewer", c.id)).toBeUndefined();
  });

  it("marks every row read at once", async () => {
    await h.submittedPurchase({ vendor: "All read" });
    await write("mark-all-inbox-read", "reviewer", {});
    expect(await count("reviewer")).toBe(0);
    expect((await list("reviewer", { unread_only: true })).items).toEqual([]);
  });

  it("takes a row out on Done, brings it back with only what is new, and Undo puts it back whole", async () => {
    const c = await h.submittedPurchase({ vendor: "Done" });
    const key = keyOf(c.id);
    h.clock.advance(1_000);
    const done = await write("mark-inbox-done", "reviewer", { group_keys: [key] });
    expect(done.groups[0]?.previous.done_through).toBeNull();
    expect(await rowFor("reviewer", c.id)).toBeUndefined();
    // The reviewer follows the case, so a comment brings it back with that notice alone.
    h.clock.advance(1_000);
    await comment("requester", c.id, "Uploaded the second quote.");
    const back = await rowFor("reviewer", c.id);
    expect(back?.main.kind).toBe("commented");
    expect(back?.main.reason).toBe(
      `${h.people.requester.displayName} commented: Uploaded the second quote.`,
    );
    expect(back?.others).toEqual([]);
    await write("undo-inbox-done", "reviewer", {
      groups: [{ group_key: key, done_through: done.groups[0]?.previous.done_through ?? null }],
    });
    expect((await rowFor("reviewer", c.id))?.others.length).toBeGreaterThan(0);
  });

  it("marks Done every read row not snoozed, leaving the unread", async () => {
    const read = await h.submittedPurchase({ vendor: "Read done" });
    const unread = await h.submittedPurchase({ vendor: "Unread kept" });
    await write("mark-inbox-read", "reviewer", { group_keys: [keyOf(read.id)] });
    const done = await write("mark-read-inbox-done", "reviewer", {});
    expect(done.groups.map((g) => g.group_key)).toContain(keyOf(read.id));
    expect(await rowFor("reviewer", read.id)).toBeUndefined();
    expect(await rowFor("reviewer", unread.id)).toBeDefined();
  });

  it("snoozes a row until a time, shows it again on a newer notice, and the job brings it back to the top", async () => {
    const c = await h.submittedPurchase({ vendor: "Snoozed" });
    const key = keyOf(c.id);
    const until = new Date(h.clock.now().getTime() + 3_600_000).toISOString();
    await expect(
      write("snooze-inbox", "reviewer", { group_keys: [key], until: h.clock.now().toISOString() }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    await write("snooze-inbox", "reviewer", { group_keys: [key], until });
    expect(await rowFor("reviewer", c.id)).toBeUndefined();
    expect((await rowFor("reviewer", c.id, { snoozed: "only" }))?.snoozed_until).toBe(until);
    await write("unsnooze-inbox", "reviewer", { group_keys: [key] });
    expect((await rowFor("reviewer", c.id))?.snoozed_until).toBeNull();

    await write("snooze-inbox", "reviewer", { group_keys: [key], until });
    h.clock.advance(1_000);
    const woken = h.clock.now().toISOString();
    await comment("requester", c.id, "One more thing.");
    expect((await rowFor("reviewer", c.id))?.main.kind).toBe("commented");

    const later = await h.submittedPurchase({ vendor: "Woken" });
    const wake = new Date(h.clock.now().getTime() + 3_600_000).toISOString();
    await write("snooze-inbox", "reviewer", { group_keys: [keyOf(later.id)], until: wake });
    h.clock.advance(3_600_000 + 1_000);
    await h.drain();
    expect((await rowFor("reviewer", later.id))?.moved_to_inbox_at).toBe(wake);
    // The snooze the comment woke does not bring its row back again when it would have ended.
    expect((await rowFor("reviewer", c.id))?.moved_to_inbox_at).toBe(woken);
  });

  it("keeps a row's snooze, and the place an unsnooze gave it, when the row is read", async () => {
    const c = await h.submittedPurchase({ vendor: "Read while snoozed" });
    const key = keyOf(c.id);
    const until = new Date(h.clock.now().getTime() + 3_600_000).toISOString();
    await write("snooze-inbox", "reviewer", { group_keys: [key], until });
    await write("mark-inbox-read", "reviewer", { group_keys: [key] });
    expect(await rowFor("reviewer", c.id)).toBeUndefined();
    expect((await rowFor("reviewer", c.id, { snoozed: "only" }))?.snoozed_until).toBe(until);
    h.clock.advance(60_000);
    const back = h.clock.now().toISOString();
    await write("unsnooze-inbox", "reviewer", { group_keys: [key] });
    await write("mark-inbox-unread", "reviewer", { group_keys: [key] });
    expect((await rowFor("reviewer", c.id))?.moved_to_inbox_at).toBe(back);
  });

  it("filters by kind, by who caused a notice, by process, and pages in either order", async () => {
    const c = await h.submittedPurchase({ vendor: "Filtered" });
    await comment("admin", c.id, `${at("reviewer")} please look.`);
    expect(await rowFor("reviewer", c.id, { kinds: ["mentioned"] })).toBeDefined();
    expect(await rowFor("reviewer", c.id, { kinds: ["overdue"] })).toBeUndefined();
    expect(await rowFor("reviewer", c.id, { from_actor_id: h.people.admin.id })).toBeDefined();
    expect(await rowFor("reviewer", c.id, { from_actor_id: h.people.approver.id })).toBeUndefined();
    expect(await rowFor("reviewer", c.id, { process_id: processId })).toBeDefined();
    const newest = await h.runAll<Page>("list-inbox", "reviewer", { limit: 1 });
    const oldest = await h.runAll<Page>("list-inbox", "reviewer", { limit: 1, order: "oldest" });
    const keys = (pages: Page[]) => pages.flatMap((p) => p.items.map((r) => r.id));
    expect(keys(newest).length).toBeGreaterThan(1);
    expect(keys(oldest)).toEqual([...keys(newest)].reverse());
    const unreadFirst = keys(
      await h.runAll<Page>("list-inbox", "reviewer", { unread_first: true }),
    );
    expect(new Set(unreadFirst)).toEqual(new Set(keys(newest)));
    // The first page counts every row its filters keep; a page by cursor counts none.
    expect(newest[0]?.total).toBe(keys(newest).length);
    expect(newest[1]?.total).toBeNull();
    const mentioned = await h.runAll<Page>("list-inbox", "reviewer", { kinds: ["mentioned"] });
    expect(mentioned[0]?.total).toBe(keys(mentioned).length);
  });

  it("marks the decider's row of a case Done once they decide, and a viewing of the case reads it but a Return", async () => {
    const at = await h.purchaseToApproval({ vendor: "Coupled" });
    // The reviewer decided Legal review last: their row of the case is Done, so it leaves their
    // Inbox rather than saying the ask was theirs (daily walkthrough D-12).
    expect(await rowFor("reviewer", at.case.id)).toBeUndefined();
    // A later word on the case brings it back with only that.
    h.clock.advance(1_000);
    await comment("requester", at.case.id, "Thanks for the quick review.");
    const back = await rowFor("reviewer", at.case.id);
    expect(back?.main.kind).toBe("commented");
    expect(back?.others).toEqual([]);
    // Viewing the case reads the approver's row.
    expect((await rowFor("approver", at.case.id))?.unread).toBe(true);
    const view = { project_id: h.organization.projectId, case_id: at.case.id };
    // A viewing reads up to what it was shown, not up to now.
    const before = new Date(h.clock.now().getTime() - 3_600_000).toISOString();
    await h.run("mark-case-read", "approver", { ...view, read_through: before });
    expect((await rowFor("approver", at.case.id))?.unread).toBe(true);
    await h.run("mark-case-read", "approver", {
      ...view,
      read_through: h.clock.now().toISOString(),
    });
    expect((await rowFor("approver", at.case.id))?.unread).toBe(false);
    // A Return asks the requester to act: viewing the case leaves it unread, and it leads the row.
    await h.decide("approver", at.case.id, "approval", "Return", { rationale: "A second quote." });
    await h.run("mark-case-read", "requester", {
      ...view,
      read_through: h.clock.now().toISOString(),
    });
    const returned = await rowFor("requester", at.case.id);
    expect(returned?.unread).toBe(true);
    expect(returned?.main).toMatchObject({
      kind: "returned",
      excerpt: "A second quote.",
      reason: `${h.people.approver.displayName} returned it to you from Approval: A second quote.`,
    });
  });

  it("only reads the decider's row while another ask on the case still waits on them (review B2)", async () => {
    const c = await h.submittedPurchase({ vendor: "Two asks" });
    // The reviewer holds Budget review and Legal review on one case.
    await h.decide("reviewer", c.id, "budget", "Approve");
    const kept = await rowFor("reviewer", c.id);
    expect(kept?.unread).toBe(false);
    expect(kept?.done).toBe(false);
    await h.decide("reviewer", c.id, "legal", "Approve");
    expect(await rowFor("reviewer", c.id)).toBeUndefined();
  });

  it("brings the returner's row back, unread, once the approval waits on them again (review S1)", async () => {
    const at = await h.purchaseToApproval({ vendor: "Back again" });
    await h.decide("approver", at.case.id, "approval", "Return", { rationale: "A second quote." });
    // The approval is still theirs, held for the resubmission: the row stays, read.
    expect((await rowFor("approver", at.case.id))?.unread).toBe(false);
    h.clock.advance(1_000);
    await h.bindQuoteAndJustification(at.case.id);
    await h.decide("requester", at.case.id, "documents", "Submit");
    await h.drain();
    for (const id of ["budget", "legal"]) {
      const asks = await h.run<{ items: { requirement_id: string }[] }>(
        "list-assignments",
        "reviewer",
        {
          mine: true,
          case_id: at.case.id,
        },
      );
      if (asks.items.some((a) => a.requirement_id === id))
        await h.decide("reviewer", at.case.id, id, "Approve");
    }
    await h.drain();
    const back = await rowFor("approver", at.case.id);
    expect(back?.unread).toBe(true);
  });

  it("only reads the decider's row when someone asked them something a decision may not answer", async () => {
    const c = await h.submittedPurchase({ vendor: "Asked" });
    await comment("requester", c.id, `${at("reviewer")} is the quote fine?`);
    await h.decide("reviewer", c.id, "budget", "Approve");
    const row = await rowFor("reviewer", c.id);
    expect(row?.unread).toBe(false);
    expect([row?.main.kind, ...(row?.others ?? []).map((n) => n.kind)]).toContain("mentioned");
  });

  it("says what a decision did to the decider's row: read while someone's question waits, Done once nothing does (review R2-S4)", async () => {
    const c = await h.submittedPurchase({ vendor: "Said back" });
    await comment("requester", c.id, `${at("reviewer")} is the quote fine?`);
    type Decided = { inbox?: "done" | "read" };
    const first = await h.decide<Decided>("reviewer", c.id, "budget", "Approve");
    expect(first.inbox).toBe("read");
    // Read now, the question no longer holds the row: the last ask's decision makes it Done.
    const second = await h.decide<Decided>("reviewer", c.id, "legal", "Approve");
    expect(second.inbox).toBe("done");
  });

  it("dates a question written while a decision marked the row Done after it, so the row comes back (review R2-S3)", async () => {
    const c = await h.submittedPurchase({ vendor: "Late word" });
    const plain = await comment("requester", c.id, "The quote is attached.");
    h.clock.advance(1_000);
    await h.decide("reviewer", c.id, "budget", "Approve");
    // A mention's transaction begins before the last decision and commits after it.
    const begun = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const late = h.inContext("requester", async (ctx) => {
      begun.resolve();
      await go.promise;
      await createNotice(ctx.tx, scopeOf(ctx), {
        kind: "mentioned",
        key: noticeKey.of("mentioned", plain.id, h.people.reviewer.id),
        actorId: h.people.reviewer.id,
        projectId: h.organization.projectId,
        caseId: c.id,
        assignmentId: null,
        detail: { comment_id: plain.id, by_actor_id: h.people.requester.id },
      });
    });
    await begun.promise;
    h.clock.advance(1_000);
    await h.decide("reviewer", c.id, "legal", "Approve");
    expect(await rowFor("reviewer", c.id)).toBeUndefined();
    go.resolve();
    await late;
    const back = await rowFor("reviewer", c.id);
    expect(back?.unread).toBe(true);
    expect(back?.main.kind).toBe("mentioned");
  });

  it("never deadlocks a decision that writes a Return against a comment that mentions both people (review R2 lock order)", async () => {
    const isDeadlock = (e: unknown) => {
      const text = `${(e as { code?: string })?.code ?? ""} ${String((e as Error)?.message ?? e)} ${String((e as { cause?: { code?: string } })?.cause?.code ?? "")}`;
      return /40P01|deadlock/i.test(text);
    };
    // The cases are made at once, each its own Case's commands, and raced one after another: made
    // one after another they took most of the test, 45 to 78 s under load.
    const cases = await Promise.all(
      Array.from({ length: 8 }, (_, round) =>
        h.purchaseToApproval({ vendor: `Crossing ${round}` }),
      ),
    );
    for (const c of cases) {
      // The approver returns the case, which tells the requester and marks the approver's own
      // row, while the reviewer mentions both on it.
      const results = await Promise.allSettled([
        h.decide("approver", c.case.id, "approval", "Return", { rationale: "A second quote." }),
        comment("reviewer", c.case.id, `${at("approver")} and ${at("requester")}, see the quote.`),
      ]);
      const deadlocked = results.filter((r) => r.status === "rejected" && isDeadlock(r.reason));
      expect(deadlocked).toEqual([]);
      expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    }
  });

  it("takes a case before its inbox groups, so a decision's own notice and a comment that mentions both people never wait on each other in turn (review R2 lock order)", async () => {
    // Who decides sorts first and whom their notice tells second, the order in which a comment
    // that names both would lock their groups were the groups locked as notices are written.
    const [p, q] = (["approver", "requester", "reviewer", "admin"] as const)
      .map((name) => ({ name, id: h.people[name].id }))
      .sort((x, y) => (x.id < y.id ? -1 : 1)) as [
      { name: Person; id: string },
      { name: Person; id: string },
    ];
    for (let round = 0; round < 3; round++) {
      const c = await h.submittedPurchase({ vendor: `Interleaved ${round}` });
      const said = await comment("admin", c.id, `Round ${round}.`);
      const noticeOf = (kind: "replied" | "mentioned", to: string, by: string) => ({
        kind,
        key: noticeKey.of(kind, `${said.id}-${round}-${kind}-${to}`, to),
        actorId: to,
        projectId: h.organization.projectId,
        caseId: c.id,
        assignmentId: null,
        detail: { comment_id: said.id, by_actor_id: by },
      });
      const written = Promise.withResolvers<void>();
      const go = Promise.withResolvers<void>();
      // A decision: the case held from its start, a notice to someone, then its decider's row.
      const decision = h.inContext(p.name, async (ctx) => {
        await asSystem(ctx.tx, scopeOf(ctx), (inner) =>
          inner.execute(sql`SELECT 1 FROM cases WHERE id = ${c.id} FOR NO KEY UPDATE`),
        );
        await createNotices(ctx.tx, scopeOf(ctx), [noticeOf("replied", q.id, p.id)]);
        written.resolve();
        await go.promise;
        await doneCaseGroup(ctx.tx, scopeOf(ctx), c.id, false);
      });
      await written.promise;
      // A comment naming both, meanwhile: it waits on the case, never on a group.
      const mention = h.inContext("admin", (ctx) =>
        createNotices(ctx.tx, scopeOf(ctx), [
          noticeOf("mentioned", p.id, h.people.admin.id),
          noticeOf("mentioned", q.id, h.people.admin.id),
        ]),
      );
      await untilWaiting(h, sql`wait_event_type = 'Lock'`);
      go.resolve();
      const results = await Promise.allSettled([decision, mention]);
      expect(
        results.flatMap((r) =>
          r.status === "rejected" ? [String(r.reason?.cause?.code ?? r.reason)] : [],
        ),
      ).toEqual([]);
    }
  });

  it("follows and unfollows a case, which the case's read says", async () => {
    const c = await h.submittedPurchase({ vendor: "Followed" });
    const of = { project_id: h.organization.projectId, case_id: c.id };
    const detail = () => h.run<{ following: boolean }>("get-case", "admin", of);
    expect((await detail()).following).toBe(false);
    expect(await h.run("follow-case", "admin", of)).toEqual({ case_id: c.id, following: true });
    expect((await detail()).following).toBe(true);
    await comment("requester", c.id, "Followed now.");
    expect((await rowFor("admin", c.id))?.main.kind).toBe("commented");
    expect(await h.run("unfollow-case", "reviewer", of)).toEqual({
      case_id: c.id,
      following: false,
    });
    expect((await h.run<{ following: boolean }>("get-case", "reviewer", of)).following).toBe(false);
  });

  it("announces a notice and a change of state to its person alone, and the delta answers the row", async () => {
    const newest = async () =>
      (await newestEventSequence(h.db, {
        organizationId: h.organization.organizationId,
        actorId: h.people.admin.id,
      })) ?? 0;
    type Delta = { events: { type: string }[]; rows: SyncRow[] };
    const delta = (person: Person, after: number) =>
      h.run<Delta>("get-sync-delta", person, { after: String(after), limit: 500 });
    const c = await h.submittedPurchase({ vendor: "Announced" });
    const from = await newest();
    await comment("admin", c.id, `${at("reviewer")} a question.`);
    await write("mark-inbox-read", "reviewer", { group_keys: [keyOf(c.id)] });
    const theirs = await delta("reviewer", from);
    const types = theirs.events.map((e) => e.type);
    expect(types).toContain("notification.created");
    expect(types).toContain("inbox_state.changed");
    const row = theirs.rows.find((r) => r.model === "inbox" && r.id === keyOf(c.id));
    expect(row?.data).toMatchObject({ unread: false });
    const admin = await delta("admin", from);
    expect(
      admin.events.filter(
        (e) => e.type.startsWith("notification.") || e.type.startsWith("inbox_state."),
      ),
    ).toEqual([]);
  });
});
