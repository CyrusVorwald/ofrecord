import { uuidv7 } from "@ofrecord/db/ids";
import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase, type Person } from "../testing/harness.ts";

/**
 * Following and the inbox's own notices (ADR 0015; docs/api-surface.md, Inbox): a decision or a
 * comment on a case reaches everyone who follows it but whoever made it, kept for the inbox alone,
 * and a notice is read by its recipient and the System Actor only.
 */
describe.skipIf(!hasDatabase())("following and the inbox's notices", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h.close();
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

  it("tells a case's followers of each decision, never its decider, for the inbox alone", async () => {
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

  it("follows an explicit Follow and leaves out an Unfollow", async () => {
    const at = await h.purchaseToApproval({ vendor: "Chosen" });
    const choose = (person: Person, following: boolean) =>
      h.sql(person, (tx) =>
        tx.execute(
          sql`INSERT INTO case_follows (id, organization_id, project_id, case_id, actor_id, following, created_by_actor_id)
              VALUES (${uuidv7()}, ${h.organization.organizationId}, ${h.organization.projectId}, ${at.case.id}, ${h.people[person].id}, ${following}, ${h.people[person].id})`,
        ),
      );
    await choose("admin", true);
    await choose("reviewer", false);
    await h.run("create-comment", "requester", { case_id: at.case.id, body: "Any news?" });
    expect(who(await noticesOn(at.case.id, "commented"))).toEqual(people("admin", "approver"));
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
