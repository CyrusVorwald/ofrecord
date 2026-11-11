import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotFound,
  type Person,
} from "../testing/harness.ts";

/**
 * Unread comments (docs/api-surface.md, Collaboration): who follows a case, what counts as unread,
 * the read marker, the cases with unread comments across projects, and a mention's notice, which
 * waits five minutes and is dropped once read. Its own harness, since counts are per person.
 */
describe.skipIf(!hasDatabase())("unread comments", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    // These tests read each notice as sent at once, not held for the daily summary.
    await h.noticesAtOnce();
  });
  afterAll(async () => {
    await h?.close();
  });

  const project_id = () => h.organization.projectId;
  type Posted = { id: string; created_at: string };
  const comment = (person: Person, caseId: string, body: string) =>
    h.run<Posted>("create-comment", person, { case_id: caseId, body });
  const markRead = (person: Person, caseId: string, at: string) =>
    h.run<{ read_through: string }>("mark-case-read", person, {
      project_id: project_id(),
      case_id: caseId,
      read_through: at,
    });
  /** What the case list says of one case to a person. */
  const unreadIn = async (person: Person, caseId: string) =>
    (
      await h.run<{ items: { id: string; unread_comments: number }[] }>("list-cases", person, {
        project_id: project_id(),
        limit: 200,
      })
    ).items.find((c) => c.id === caseId)?.unread_comments;
  type UnreadPage = {
    items: { case_id: string; unread: number; last_author_actor_id: string; title: string }[];
    next_cursor: string | null;
    total: number | null;
  };
  const unreadCases = (person: Person, input: Record<string, unknown> = {}) =>
    h.run<UnreadPage>("list-unread-cases", person, input);

  it("lists the followed cases with unread comments, the newest first, 25 to a page, counted", async () => {
    const started: string[] = [];
    for (const vendor of ["First", "Second", "Third"]) {
      const caseId = (await h.startPurchase({ amount: "10", vendor })).case.id;
      started.push(caseId);
      h.clock.advance(1000);
      await comment("admin", caseId, `About ${vendor}.`);
    }
    // A second comment by someone else, and one of the requester's own, which is not unread.
    h.clock.advance(1000);
    await comment("reviewer", started[0] as string, "And this.");
    await comment("requester", started[0] as string, "Mine.");
    const first = await unreadCases("requester", { limit: 2 });
    expect(first.total).toBe(3);
    expect(first.items.map((r) => [r.case_id, r.unread])).toEqual([
      [started[0], 2],
      [started[2], 1],
    ]);
    expect(first.items[0]?.last_author_actor_id).toBe(h.people.reviewer.id);
    const rest = await unreadCases("requester", { limit: 2, cursor: first.next_cursor });
    expect(rest).toMatchObject({ total: null, next_cursor: null });
    expect(rest.items.map((r) => r.case_id)).toEqual([started[1]]);
    // Someone who follows none of them lists none.
    expect((await unreadCases("approver")).total).toBe(0);
  });

  const readThrough = async (person: Person, caseId: string) =>
    (await h.run<{ read_through: string | null }>("list-comments", person, { case_id: caseId }))
      .read_through;

  it("follows a case by taking part, commenting, or a notice, and never by reading it", async () => {
    const started = (await h.startPurchase({ amount: "10", vendor: "Followed" })).case;
    const caseId = started.id;
    // A follower who never read it has read nothing since it started; anyone else, nothing at all.
    expect(await readThrough("requester", caseId)).toBe(started.created_at);
    expect(await readThrough("reviewer", caseId)).toBeNull();
    const told = await comment(
      "admin",
      caseId,
      `Thoughts, ${mentionMarkdown("Ada Approver", h.people.approver.id)}?`,
    );
    const deleted = await comment("admin", caseId, "Wrong case.");
    await h.run("delete-comment", "admin", { comment_id: deleted.id });
    // The starter takes part; the deleted comment is not unread.
    expect(await unreadIn("requester", caseId)).toBe(1);
    // The approver reads every case but follows this one by the mention's notice.
    expect(await unreadIn("approver", caseId)).toBe(1);
    // The reviewer reads every case and follows none of this one's until they comment.
    expect(await unreadIn("reviewer", caseId)).toBe(0);
    h.clock.advance(1000);
    await comment("reviewer", caseId, "I can help.");
    expect(await unreadIn("reviewer", caseId)).toBe(1);
    h.clock.advance(1000);
    await comment("requester", caseId, "Thanks.");
    expect(await unreadIn("reviewer", caseId)).toBe(2);
    expect(await unreadIn("requester", caseId)).toBe(2);
    // Read through the newest comment, nothing is unread; an edit is not new.
    const read = await markRead("requester", caseId, told.created_at);
    expect(await unreadIn("requester", caseId)).toBe(1);
    await h.run("update-comment", "admin", { comment_id: told.id, body: "Thoughts?" });
    expect(await unreadIn("requester", caseId)).toBe(1);
    expect(await readThrough("requester", caseId)).toBe(read.read_through);
  });

  it("a case list row carries the newest unread comment's instant, and none once read", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Newest" })).case.id;
    const rowOf = async (person: Person, asOf?: string) =>
      (
        await h.run<{
          items: { id: string; unread_comments: number; last_comment_at: string | null }[];
        }>("list-cases", person, {
          project_id: project_id(),
          limit: 200,
          ...(asOf ? { as_of: asOf } : {}),
        })
      ).items.find((c) => c.id === caseId);
    expect(await rowOf("requester")).toMatchObject({ unread_comments: 0, last_comment_at: null });
    h.clock.advance(1000);
    await comment("admin", caseId, "One.");
    h.clock.advance(1000);
    const newest = await comment("reviewer", caseId, "Two.");
    h.clock.advance(1000);
    // The requester's own comment is not unread, so it is not the newest unread.
    await comment("requester", caseId, "Mine.");
    expect(await rowOf("requester")).toMatchObject({
      unread_comments: 2,
      last_comment_at: newest.created_at,
    });
    // As of an earlier instant no one follows, so nothing is unread.
    expect(await rowOf("requester", newest.created_at)).toMatchObject({
      unread_comments: 0,
      last_comment_at: null,
    });
    await markRead("requester", caseId, newest.created_at);
    expect(await rowOf("requester")).toMatchObject({ unread_comments: 0, last_comment_at: null });
  });

  it("marks a case read and back, as Mark as read and its Undo do (CL-3)", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Undone" })).case.id;
    h.clock.advance(1000);
    await comment("admin", caseId, "One.");
    h.clock.advance(1000);
    await comment("reviewer", caseId, "Two.");
    expect(await unreadIn("requester", caseId)).toBe(2);
    const read = await h.run<{
      read_through: string;
      was_read_through: string | null;
      was_inbox_read_through: string | null;
    }>("mark-case-read", "requester", {
      project_id: project_id(),
      case_id: caseId,
      read_through: h.clock.now().toISOString(),
    });
    expect(await unreadIn("requester", caseId)).toBe(0);
    expect(read.was_read_through).toBeNull();
    // Reading the case read its inbox group too, which was unread before.
    const inboxRead = async () =>
      (
        await h.sql("system", (tx) =>
          rows<{ read_through: Date | null }>(
            tx,
            sql`SELECT read_through FROM inbox_states
                 WHERE actor_id = ${h.people.requester.id} AND group_key = ${`case:${caseId}`}`,
          ),
        )
      )[0]?.read_through ?? null;
    expect(read.was_inbox_read_through).toBeNull();
    expect(await inboxRead()).not.toBeNull();
    const undone = await h.run<{ read_through: string | null }>("mark-case-unread", "requester", {
      project_id: project_id(),
      case_id: caseId,
      read_through: read.was_read_through,
      inbox_read_through: read.was_inbox_read_through,
    });
    expect(undone.read_through).toBeNull();
    expect(await unreadIn("requester", caseId)).toBe(2);
    // Undo puts the inbox group back where Mark as read found it: unread.
    expect(await inboxRead()).toBeNull();
    // It never moves the marker forward.
    const again = await markRead("requester", caseId, h.clock.now().toISOString());
    await h.run("mark-case-unread", "requester", {
      project_id: project_id(),
      case_id: caseId,
      read_through: new Date(h.clock.now().getTime() + 60_000).toISOString(),
    });
    expect(await readThrough("requester", caseId)).toBe(again.read_through);
    // A second Mark as read answers the marker it found, and its Undo puts the marker back there.
    h.clock.advance(1000);
    const second = await h.run<{ read_through: string; was_read_through: string | null }>(
      "mark-case-read",
      "requester",
      { project_id: project_id(), case_id: caseId, read_through: h.clock.now().toISOString() },
    );
    expect(second.was_read_through).toBe(again.read_through);
    const back = await h.run<{ read_through: string | null }>("mark-case-unread", "requester", {
      project_id: project_id(),
      case_id: caseId,
      read_through: second.was_read_through,
    });
    expect(back.read_through).toBe(again.read_through);
    // Another project's case is not found.
    await expect(
      h.run("mark-case-unread", "requester", {
        project_id: project_id(),
        case_id: "0190a000-0000-7000-8000-00000000dead",
        read_through: null,
      }),
    ).rejects.toSatisfy(isNotFound);
  });

  it("follows a case asked on, decided, or answered on, and leaves it with the project", async () => {
    const caseId = (await h.purchaseToApproval({ vendor: "Asked" })).case.id;
    await h.run("add-requirement", "admin", {
      project_id: project_id(),
      case_id: caseId,
      requirement: {
        id: "sign-off",
        name: "Sign-off",
        kind: "acknowledgement",
        satisfiedBy: { any: true },
        assignment: { members: [h.people.approver.email] },
      },
      reason: "The approver is asked by name.",
    });
    const asked = await comment("admin", caseId, "Any news?");
    // The reviewer decided its reviews; the approver is asked by name.
    expect(await unreadIn("reviewer", caseId)).toBe(1);
    expect(await unreadIn("approver", caseId)).toBe(1);
    // The admin takes no part, but is told of a reply to their comment.
    h.clock.advance(1000);
    await h.run("create-comment", "approver", {
      case_id: caseId,
      parent_comment_id: asked.id,
      body: "Soon.",
    });
    expect(await unreadIn("admin", caseId)).toBe(1);
    const listed = async () =>
      (await unreadCases("approver", { limit: 25 })).items.some((r) => r.case_id === caseId);
    await h.run("create-comment", "requester", { case_id: caseId, body: "Thanks." });
    expect(await listed()).toBe(true);
    // Removed from the project, the approver lists it no longer.
    await h.revokeGrants("approver");
    try {
      expect(await listed()).toBe(false);
    } finally {
      await h.grantRole("approver", "Contributor");
    }
  });

  it("counts a case's unread comments on its assignment, and unassigned leaves the case out", async () => {
    // A purchase of 10 with its documents submitted waits on the reviewer's role for Budget review.
    const started = await h.startPurchase({ amount: "10", vendor: "Pooled" });
    const caseId = started.case.id;
    await h.bindQuoteAndJustification(caseId);
    await h.drain();
    await h.decide("requester", caseId, "documents", "Submit");
    await comment("reviewer", caseId, "Looking at it.");
    h.clock.advance(1000);
    const posted = await comment("admin", caseId, "The quote is attached.");
    const waiting = async () =>
      (
        await h.runAll<{
          items: { case_id: string; requirement_id: string; unread_comments: number }[];
          next_cursor: string | null;
        }>("list-assignments", "reviewer", { mine: true })
      )
        .flatMap((p) => p.items)
        .find((a) => a.case_id === caseId && a.requirement_id === "budget");
    expect((await waiting())?.unread_comments).toBe(1);
    // The plain list still shows it; unassigned leaves it out and counts one fewer.
    const plain = await unreadCases("reviewer");
    expect(plain.items.some((r) => r.case_id === caseId)).toBe(true);
    expect(await unreadCases("reviewer", { unassigned: false })).toEqual(plain);
    const unassigned = await unreadCases("reviewer", { unassigned: true });
    expect(unassigned.items.some((r) => r.case_id === caseId)).toBe(false);
    expect(unassigned.total).toBe((plain.total ?? 0) - 1);
    // The requester is not waited on here, so unassigned keeps it for them.
    expect(
      (await unreadCases("requester", { unassigned: true })).items.some(
        (r) => r.case_id === caseId,
      ),
    ).toBe(true);
    await markRead("reviewer", caseId, posted.created_at);
    expect((await waiting())?.unread_comments).toBe(0);
  });

  it("moves the marker forward only, never past now, and only on a case the caller reads", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Marked" })).case.id;
    const now = h.clock.now();
    const later = new Date(now.getTime() + 60_000).toISOString();
    expect((await markRead("requester", caseId, later)).read_through).toBe(now.toISOString());
    const earlier = new Date(now.getTime() - 60_000).toISOString();
    expect((await markRead("requester", caseId, earlier)).read_through).toBe(now.toISOString());
    // A marker covers the millisecond a client names, whose comments are microseconds apart.
    h.clock.advance(5000);
    const named = new Date(now.getTime() + 1000).toISOString();
    expect((await markRead("requester", caseId, named)).read_through).toBe(named);
    const [stored] = await h.sql("requester", (tx) =>
      rows<{ us: number }>(
        tx,
        sql`SELECT extract(microseconds FROM read_through)::int % 1000 AS us FROM case_reads WHERE case_id = ${caseId}`,
      ),
    );
    expect(stored?.us).toBe(999);
    const elsewhere = (await h.startPurchase({ amount: "10", vendor: "Not theirs", by: "admin" }))
      .case.id;
    await expect(markRead("requester", elsewhere, later)).rejects.toSatisfy(isNotFound);
    // A case it can read, named under another project, is not found either.
    const project = await h.run<{ id: string }>("create-project", "admin", { name: "Elsewhere" });
    await expect(
      h.run("mark-case-read", "admin", {
        project_id: project.id,
        case_id: caseId,
        read_through: later,
      }),
    ).rejects.toSatisfy(isNotFound);
    const listed = await h.run<{ read_through: string | null }>("list-comments", "approver", {
      case_id: caseId,
    });
    expect(listed.read_through).toBeNull();
  });

  it("emails a mention only once it has gone unread for five minutes", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Waited" })).case.id;
    const at = (person: Person) =>
      mentionMarkdown(h.people[person].displayName, h.people[person].id);
    const mails = async (person: Person) =>
      (await h.mailTo(person)).filter((m) => m.text.includes("mentioned you")).length;
    const before = { reviewer: await mails("reviewer"), approver: await mails("approver") };
    const posted = await comment(
      "requester",
      caseId,
      `${at("reviewer")} and ${at("approver")}, please look.`,
    );
    await h.drain();
    expect(await mails("reviewer")).toBe(before.reviewer);
    // The approver reads it in time; the reviewer does not.
    await markRead("approver", caseId, posted.created_at);
    h.clock.advance(5 * 60_000);
    await h.drain();
    expect(await mails("reviewer")).toBe(before.reviewer + 1);
    expect(await mails("approver")).toBe(before.approver);
  });

  it("emails a mention an edit adds, though its reader read the comment", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Edited" })).case.id;
    const mails = async () =>
      (await h.mailTo("approver")).filter((m) => m.text.includes("mentioned you")).length;
    const before = await mails();
    const posted = await comment("requester", caseId, "Please look.");
    await markRead("approver", caseId, posted.created_at);
    h.clock.advance(1000);
    await h.run("update-comment", "requester", {
      comment_id: posted.id,
      body: `${mentionMarkdown("Ada Approver", h.people.approver.id)}, please look.`,
    });
    h.clock.advance(5 * 60_000);
    await h.drain();
    expect(await mails()).toBe(before + 1);
  });
});
