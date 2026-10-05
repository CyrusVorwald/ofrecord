import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase, type Person } from "../testing/harness.ts";

/**
 * Who can read a case, whom a comment may mention, and the notices a mention or a reply sends
 * (docs/api-surface.md, Collaboration and Notices). Its own harness, since it changes grants.
 */
describe.skipIf(!hasDatabase())("mentions and their notices", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  const at = (person: Person) => mentionMarkdown(h.people[person].displayName, h.people[person].id);
  const comment = (person: Person, caseId: string, body: string, parentId?: string) =>
    h.run<{ id: string }>("create-comment", person, {
      case_id: caseId,
      body,
      ...(parentId ? { parent_comment_id: parentId } : {}),
    });
  const readers = async (caseId: string) =>
    (
      await h.run<{ items: { display_name: string }[] }>("list-case-readers", "requester", {
        project_id: h.organization.projectId,
        case_id: caseId,
      })
    ).items.map((r) => r.display_name);
  type Notice = { kind: string; key: string; actor_id: string; drop_reason: string | null };
  const noticesOf = async (commentId: string) =>
    (
      await h.sql("admin", (tx) =>
        tx.execute(
          sql`SELECT kind, key, actor_id, drop_reason FROM notifications WHERE detail->>'comment_id' = ${commentId} ORDER BY key`,
        ),
      )
    ).rows as unknown as Notice[];
  const cannotSee = (name: string) => (e: unknown) =>
    isServiceError(e, "invalid") &&
    (e.details.issues as { path: string[]; message: string }[]).some(
      (i) => i.path.join(".") === "body" && i.message === `${name} cannot see this case.`,
    );

  it("tells each person mentioned once, the parent's author of a reply, and never the writer", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Told" })).case.id;
    const top = await comment(
      "requester",
      caseId,
      `${at("reviewer")} and ${at("admin")}, see this. ${at("requester")}`,
    );
    expect(await noticesOf(top.id)).toEqual([
      {
        kind: "mentioned",
        key: `mentioned:${top.id}:${h.people.admin.id}`,
        actor_id: h.people.admin.id,
        drop_reason: null,
      },
      {
        kind: "mentioned",
        key: `mentioned:${top.id}:${h.people.reviewer.id}`,
        actor_id: h.people.reviewer.id,
        drop_reason: null,
      },
    ]);
    // Mentioned in the reply and author of its parent: the mention alone.
    const mentioning = await comment("reviewer", caseId, `Done, ${at("requester")}.`, top.id);
    expect((await noticesOf(mentioning.id)).map((n) => n.key)).toEqual([
      `mentioned:${mentioning.id}:${h.people.requester.id}`,
    ]);
    const reply = await comment("admin", caseId, "Thanks.", top.id);
    expect((await noticesOf(reply.id)).map((n) => n.key)).toEqual([
      `replied:${reply.id}:${h.people.requester.id}`,
    ]);
    expect(await noticesOf((await comment("requester", caseId, "Mine.", top.id)).id)).toEqual([]);
    // An edit tells whoever it adds, once; keeping them in the text tells them nothing more.
    await h.run("update-comment", "requester", {
      comment_id: top.id,
      body: `${at("reviewer")}, ${at("admin")}, and ${at("approver")}, see this.`,
    });
    await h.run("update-comment", "requester", {
      comment_id: top.id,
      body: `${at("reviewer")}, ${at("admin")}, and ${at("approver")}: see this.`,
    });
    expect((await noticesOf(top.id)).map((n) => n.actor_id).sort()).toEqual(
      [h.people.admin.id, h.people.approver.id, h.people.reviewer.id].sort(),
    );
    h.clock.advance(5 * 60_000);
    await h.drain();
    const [mail] = (await h.mailTo("approver")).filter((m) => m.text.includes("mentioned you"));
    const number = (
      await h.run<{ case: { number: number } }>("get-case", "admin", {
        project_id: h.organization.projectId,
        case_id: caseId,
      })
    ).case.number;
    expect(mail?.subject).toBe(`Purchase request (Case ${number})`);
    expect(mail?.text).toContain(`Riley Requester mentioned you on Case ${number}.`);
    expect(mail?.text).toContain("> @Rowan Reviewer, @Avery Admin, and @Ada Approver: see this.");
    // Through sign-in, back to the comment on the case's History.
    expect(mail?.text).toContain(
      encodeURIComponent(`/cases/${caseId}?tab=history#comment-${top.id}`),
    );
    const replied = (await h.mailTo("requester")).find((m) => m.text.includes("replied"));
    expect(replied?.text).toContain(`Avery Admin replied to your comment on Case ${number}.`);
    // A reply's mention of its parent's author, edited out before it is sent, tells of the reply.
    const edited = await comment("reviewer", caseId, `Over to you, ${at("requester")}.`, top.id);
    await h.run("update-comment", "reviewer", { comment_id: edited.id, body: "Over to you." });
    h.clock.advance(5 * 60_000);
    await h.drain();
    expect((await noticesOf(edited.id)).map((n) => n.drop_reason)).toEqual([null]);
    const mails = (await h.mailTo("requester")).map((m) => m.text);
    expect(mails.some((t) => t.includes("Rowan Reviewer replied to your comment"))).toBe(true);
  });

  it("checks only the mentions an edit adds, so one kept of a person who left stays", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Kept" })).case.id;
    const top = await comment("requester", caseId, `Thanks ${at("admin")} and ${at("reviewer")}`);
    const restore = await h.removeMember("reviewer");
    try {
      await h.run("update-comment", "requester", {
        comment_id: top.id,
        body: `Thanks ${at("admin")} and ${at("reviewer")}.`,
      });
      await h.run("update-comment", "requester", {
        comment_id: top.id,
        body: `Thanks ${at("admin")}, ${at("reviewer")}, and ${at("approver")}.`,
      });
    } finally {
      await restore();
    }
    expect((await noticesOf(top.id)).map((n) => n.actor_id).sort()).toEqual(
      [h.people.admin.id, h.people.approver.id, h.people.reviewer.id].sort(),
    );
  });

  it("offers and accepts only the active members who can read the case", async () => {
    const decided = await h.submittedPurchase({ vendor: "Decided" });
    await h.decide("reviewer", decided.id, "budget", "Approve");
    const assigned = await h.submittedPurchase({ vendor: "Assigned" });
    await h.run("reassign", "admin", {
      project_id: h.organization.projectId,
      case_id: assigned.id,
      requirement_id: "legal",
      assignee_actor_ids: [h.people.reviewer.id],
    });
    const quinn = await h.run<{ actor_id: string }>("invite-member", "admin", {
      email: "quinn@example.com",
      display_name: "Quinn Quartermaster",
      grants: [{ role_id: h.organization.roles.Contributor, project_id: null }],
    });
    // Holders of read_all and the starter; an invited member is not offered.
    expect(await readers(decided.id)).toEqual([
      "Ada Approver",
      "Avery Admin",
      "Riley Requester",
      "Rowan Reviewer",
    ]);
    // A reader of the project without read_all who has no part in the case is not offered.
    await h.revokeGrants("approver");
    await h.grantRole("approver", "Requester");
    const everyone = ["Avery Admin", "Riley Requester", "Rowan Reviewer"];
    expect(await readers(decided.id)).toEqual(everyone);
    // Without read_all, the reviewer still reads the case they decided on and the one they are asked on.
    await h.revokeGrants("reviewer");
    await h.grantRole("reviewer", "Requester");
    expect(await readers(decided.id)).toEqual(everyone);
    expect(await readers(assigned.id)).toEqual(everyone);
    const other = await h.startPurchase({ amount: "10", vendor: "Other" });
    expect(await readers(other.case.id)).toEqual(["Avery Admin", "Riley Requester"]);
    await expect(comment("requester", other.case.id, `Hi ${at("reviewer")}`)).rejects.toSatisfy(
      cannotSee("Rowan Reviewer"),
    );
    await expect(
      comment("requester", decided.id, `Hi ${mentionMarkdown("Quinn", quinn.actor_id)}`),
    ).rejects.toSatisfy(cannotSee("Quinn Quartermaster"));
    // Someone outside the case learns nothing of it.
    const remark = await comment("requester", other.case.id, "Only us.");
    const outside = { project_id: h.organization.projectId, case_id: other.case.id };
    await expect(h.run("list-case-readers", "reviewer", outside)).rejects.toSatisfy((e) =>
      isServiceError(e, "not_found"),
    );
    await expect(
      h.run("list-comment-versions", "reviewer", { comment_id: remark.id }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
    // A removed member is offered nothing and cannot be mentioned.
    const restore = await h.removeMember("reviewer");
    expect(await readers(decided.id)).toEqual(["Avery Admin", "Riley Requester"]);
    await expect(comment("requester", decided.id, `Hi ${at("reviewer")}`)).rejects.toSatisfy(
      cannotSee("Rowan Reviewer"),
    );
    await restore();
    expect(await readers(decided.id)).toEqual(everyone);
    // A disabled Actor likewise. No operation disables one yet, and `ofrecord_app` may not.
    const disable = (when: Date | null) =>
      h.db.transaction(async (tx) => {
        await tx.execute(sql`ALTER TABLE actors NO FORCE ROW LEVEL SECURITY`);
        await tx.execute(
          sql`UPDATE actors SET disabled_at = ${when} WHERE id = ${h.people.reviewer.id}`,
        );
        await tx.execute(sql`ALTER TABLE actors FORCE ROW LEVEL SECURITY`);
      });
    await disable(new Date());
    try {
      expect(await readers(decided.id)).toEqual(["Avery Admin", "Riley Requester"]);
      await expect(comment("requester", decided.id, `Hi ${at("reviewer")}`)).rejects.toSatisfy(
        cannotSee("Rowan Reviewer"),
      );
    } finally {
      await disable(null);
    }
  });
});
