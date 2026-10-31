import { commentNotice } from "@ofrecord/engine";
import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase, type Person } from "../testing/harness.ts";
import { following } from "./follow.ts";

/**
 * Following and the inbox's own notices (ADR 0012; docs/api-surface.md, Inbox): a decision or a
 * comment on a case reaches everyone who follows it but whoever made it, in the inbox and by email
 * only to those who chose it, and a notice is read by its recipient and the System Actor only.
 */
describe.skipIf(!hasDatabase())("following and the inbox's notices", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h?.close();
  });

  type Notice = {
    kind: string;
    actor_id: string;
    sent_at: Date | null;
    drop_reason: string | null;
    detail: Record<string, unknown>;
  };
  const noticesOn = (caseId: string, kind: string) =>
    h.sql("system", (tx) =>
      rows<Notice>(
        tx,
        sql`SELECT kind, actor_id, sent_at, drop_reason, detail FROM notifications
             WHERE case_id = ${caseId} AND kind = ${kind} ORDER BY created_at, actor_id`,
      ),
    );
  const who = (list: Notice[]) => [...new Set(list.map((n) => n.actor_id))].sort();
  const people = (...list: Person[]) => list.map((p) => h.people[p].id).sort();

  it("tells a case's followers of each decision, never its decider, by default in the inbox alone", async () => {
    const at = await h.purchaseToApproval({ vendor: "Followed" });
    const decided = await noticesOn(at.case.id, "decided");
    // The requester started it, the reviewer was asked before the requester's submission, and the
    // approver was asked by the last decision; nobody hears of their own.
    expect(who(decided)).toEqual(people("requester", "reviewer", "approver"));
    const ofRequirement = (person: Person) =>
      decided.filter((n) => n.actor_id === h.people[person].id).map((n) => n.detail.requirement_id);
    expect(ofRequirement("requester")).toEqual(["budget", "legal"]);
    expect(ofRequirement("reviewer")).toEqual(["documents"]);
    for (const n of decided) {
      expect(n.detail.by_actor_id).not.toBe(n.actor_id);
      expect(n.sent_at).toBeNull();
      expect(n.drop_reason).toBe("preference");
    }
    expect(decided.find((n) => n.detail.requirement_id === "budget")?.detail).toMatchObject({
      by_actor_id: h.people.reviewer.id,
      outcome: "Approve",
      requirement_name: "Budget review",
    });
    await h.drain();
    expect(
      (await h.mailTo("requester")).filter((m) => m.text.includes("Budget review")),
    ).toHaveLength(0);
  });

  it("tells followers of a comment, but its author and whoever its mention or reply told", async () => {
    const at = await h.purchaseToApproval({ vendor: "Discussed" });
    const at_ = (p: Person) => mentionMarkdown(h.people[p].displayName, h.people[p].id);
    await h.run("create-comment", "requester", {
      case_id: at.case.id,
      body: `Question for ${at_("approver")}.`,
    });
    const commented = await noticesOn(at.case.id, "commented");
    expect(who(commented)).toEqual(people("reviewer"));
    expect(commented[0]?.drop_reason).toBe("preference");
    expect(who(await noticesOn(at.case.id, "mentioned"))).toEqual(people("approver"));
  });

  it("emails a decision on a followed case at once to a person who chose it", async () => {
    await h.run("update-notification-preferences", "requester", { decided: "immediate" });
    const at = await h.purchaseToApproval({ vendor: "Emailed decision" });
    await h.drain();
    const decided = await noticesOn(at.case.id, "decided");
    const theirs = decided.filter((n) => n.actor_id === h.people.requester.id);
    expect(theirs.map((n) => n.drop_reason)).toEqual([null, null]);
    expect(theirs.every((n) => n.sent_at !== null)).toBe(true);
    // The reviewer chose nothing, so theirs stays in the inbox alone.
    const reviewer = decided.filter((n) => n.actor_id === h.people.reviewer.id);
    expect(reviewer.map((n) => n.drop_reason)).toEqual(["preference"]);
    const mail = (await h.mailTo("requester")).filter((m) => m.text.includes("Emailed decision"));
    const budget = mail.find((m) =>
      m.text.startsWith("Rowan Reviewer chose Approve on Budget review.\n"),
    );
    expect(budget?.subject).toBe("Emailed decision, 30,000.00 USD");
    // Through sign-in, to the case at the requirement decided; never an emailed link.
    expect(budget?.text).toContain(encodeURIComponent(`/cases/${at.case.id}?requirement=budget`));
    expect(budget?.text).not.toContain("/email/");
    await h.run("update-notification-preferences", "requester", { decided: "off" });
  });

  it("threads a person's emails about a case by when each was made, though the later is sent first", async () => {
    await h.run("update-notification-preferences", "requester", { decided: "immediate" });
    const at = await h.purchaseToApproval({ vendor: "Sent out of order" });
    const mine = await h.sql("system", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM notifications WHERE case_id = ${at.case.id} AND kind = 'decided'
             AND actor_id = ${h.people.requester.id} ORDER BY created_at, id`,
      ),
    );
    expect(mine).toHaveLength(2);
    const [first, second] = mine as [{ id: string }, { id: string }];
    // The first one's send waits, as a busy worker's would, while the second's runs.
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE jobs SET run_at = ${new Date(h.clock.now().getTime() + 60_000)}
             WHERE key = ${`notification:${first.id}`} AND completed_at IS NULL`,
      ),
    );
    await h.drain();
    h.clock.advance(60_000);
    await h.drain();
    const subjects = await h.sql("system", (tx) =>
      rows<{ id: string; subject: string }>(
        tx,
        sql`SELECT id, subject FROM notifications WHERE id IN (${first.id}, ${second.id})`,
      ),
    );
    const subjectOf = (id: string) => subjects.find((n) => n.id === id)?.subject;
    expect(subjectOf(first.id)).toBe("Sent out of order, 30,000.00 USD");
    expect(subjectOf(second.id)).toBe("Re: Sent out of order, 30,000.00 USD");
    await h.run("update-notification-preferences", "requester", { decided: "off" });
  });

  it("emails a comment on a followed case after the wait to a person who chose it", async () => {
    await h.run("update-notification-preferences", "reviewer", { commented: "immediate" });
    const at = await h.purchaseToApproval({ vendor: "Emailed comment" });
    // After the reviewer's last decision, which read their row of the case.
    h.clock.advance(1000);
    const comment = await h.run<{ id: string }>("create-comment", "requester", {
      case_id: at.case.id,
      body: "The vendor confirmed the delivery date.",
    });
    const told = () =>
      h
        .mailTo("reviewer")
        .then((all) =>
          all.filter((m) =>
            m.text.startsWith(commentNotice.lead("commented", "Riley Requester", at.case.number)),
          ),
        );
    const before = (await told()).length;
    await h.drain();
    // A comment's notice waits, as a mention's does, so an edit or a read settles first.
    expect((await told()).length).toBe(before);
    h.clock.advance(5 * 60_000);
    await h.drain();
    const [mail] = (await told()).slice(before);
    expect(mail?.subject).toBe("Emailed comment, 30,000.00 USD");
    expect(mail?.text).toContain(
      `${commentNotice.lead("commented", "Riley Requester", at.case.number)}\n\n> The vendor confirmed the delivery date.`,
    );
    expect(mail?.text).toContain(encodeURIComponent(`#comment-${comment.id}`));
    await h.run("update-notification-preferences", "reviewer", { commented: "off" });
  });

  it("follows an explicit Follow and leaves out an Unfollow, alike from the case and from the person", async () => {
    const at = await h.purchaseToApproval({ vendor: "Chosen" });
    const of = { project_id: h.organization.projectId, case_id: at.case.id };
    await h.run("follow-case", "admin", of);
    await h.run("unfollow-case", "reviewer", of);
    await h.run("create-comment", "requester", { case_id: at.case.id, body: "Any news?" });
    expect(who(await noticesOn(at.case.id, "commented"))).toEqual(people("admin", "approver"));
    // Who the case's notices reach and what each person reads as followed are one rule.
    const follows = async (person: Person) =>
      (await h.sql(person, (tx) => following(tx, h.people[person].id, at.case.id))) ? [person] : [];
    const followed = (
      await Promise.all((["requester", "reviewer", "approver", "admin"] as const).map(follows))
    ).flat();
    expect(people(...followed)).toEqual(people("requester", "admin", "approver"));
  });

  it("shows a notice to its recipient alone, not to another reader of the case", async () => {
    const at = await h.purchaseToApproval({ vendor: "Private" });
    const seen = (person: Person) =>
      h.sql(person, (tx) =>
        rows<{ actor_id: string }>(
          tx,
          sql`SELECT actor_id FROM notifications WHERE case_id = ${at.case.id}`,
        ),
      );
    // The admin reads every case, and none of the others' notices.
    expect(await seen("admin")).toEqual([]);
    const mine = await seen("requester");
    expect(mine.length).toBeGreaterThan(0);
    expect(new Set(mine.map((n) => n.actor_id))).toEqual(new Set([h.people.requester.id]));
  });
});
