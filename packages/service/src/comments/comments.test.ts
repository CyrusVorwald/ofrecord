import { randomUUID } from "node:crypto";
import { uuidv7 } from "@ofrecord/db/ids";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBundle } from "../audit-package/bundle.ts";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

describe.skipIf(!hasDatabase())("comments and the audit log", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it("keeps a comment id the client minted, and refuses one already taken", async () => {
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Supplier",
      plural_name: "Suppliers",
      slug: "supplier",
    });
    const record = await h.run<{ id: string }>("create-record", "requester", {
      object_id: object.id,
      values: {},
    });
    const id = uuidv7();
    const posted = await h.run<{ id: string }>("create-comment", "requester", {
      id,
      record_id: record.id,
      body: "Minted here.",
    });
    expect(posted.id).toBe(id);
    const taken = (e: unknown) =>
      isServiceError(e, "conflict") && e.message === "That id is already taken.";
    await expect(
      h.run("create-comment", "reviewer", { id, record_id: record.id, body: "Again." }),
    ).rejects.toSatisfy(taken);
    // Another Organization is told the same, so the answer reveals nothing about this one.
    const other = await createHarness();
    try {
      const theirs = await other.run<{ id: string }>("create-object", "admin", {
        project_id: other.organization.projectId,
        name: "Supplier",
        plural_name: "Suppliers",
        slug: "supplier",
      });
      const theirRecord = await other.run<{ id: string }>("create-record", "requester", {
        object_id: theirs.id,
        values: {},
      });
      await expect(
        other.run("create-comment", "requester", { id, record_id: theirRecord.id, body: "Mine?" }),
      ).rejects.toSatisfy(taken);
    } finally {
      await other.close();
    }
    await expect(
      h.run("create-comment", "requester", {
        id: "not-a-uuid",
        record_id: record.id,
        body: "Bad id.",
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
  });

  it("orders a thread by when each Comment was recorded, whatever instant its id carries", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Threaded" })).case.id;
    const post = (body: string, id?: string) =>
      h.run<{ id: string }>("create-comment", "requester", {
        ...(id ? { id } : {}),
        case_id: caseId,
        body,
      });
    const first = await post("First.");
    h.clock.advance(1_000);
    // Minted by a device whose clock reads a year ago, and sent now.
    const ms = (h.clock.now().getTime() - 365 * 86_400_000).toString(16).padStart(12, "0");
    const yearOld = `${ms.slice(0, 8)}-${ms.slice(8)}-7${randomUUID().slice(15)}`;
    expect((await post("Sent after a year offline.", yearOld)).id).toBe(yearOld);
    const page = await h.run<{ items: { id: string }[]; next_cursor: string | null }>(
      "list-comments",
      "requester",
      { case_id: caseId, limit: 1 },
    );
    const rest = await h.run<{ items: { id: string }[] }>("list-comments", "requester", {
      case_id: caseId,
      limit: 1,
      cursor: page.next_cursor,
    });
    expect([...page.items, ...rest.items].map((c) => c.id)).toEqual([first.id, yearOld]);
    const bundle = await h.sql("admin", (tx) =>
      buildBundle(tx, { caseId, projectId: h.organization.projectId, asOf: h.clock.now() }),
    );
    expect(bundle.cases[0]?.comments.map((c) => c.id)).toEqual([first.id, yearOld]);
  });

  it("threads comments on a record and lets only the author delete", async () => {
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Vendor",
      plural_name: "Vendors",
      slug: "vendor",
    });
    const record = await h.run<{ id: string }>("create-record", "requester", {
      object_id: object.id,
      values: {},
    });
    const top = await h.run<{ id: string; body: string; channel: string }>(
      "create-comment",
      "requester",
      { record_id: record.id, body: "Preferred vendor." },
    );
    expect(top.channel).toBe("test");
    const reply = await h.run<{ id: string; parent_comment_id: string }>(
      "create-comment",
      "reviewer",
      { record_id: record.id, parent_comment_id: top.id, body: "Agreed." },
    );
    expect(reply.parent_comment_id).toBe(top.id);
    const list = await h.run<{ items: { id: string }[] }>("list-comments", "reviewer", {
      record_id: record.id,
    });
    expect(list.items.map((c) => c.id)).toEqual([top.id]);
    const replies = await h.run<{ items: { id: string }[] }>("list-comment-replies", "reviewer", {
      comment_id: top.id,
    });
    expect(replies.items.map((c) => c.id)).toEqual([reply.id]);
    await expect(h.run("delete-comment", "reviewer", { comment_id: top.id })).rejects.toSatisfy(
      (e) => isServiceError(e, "not_found"),
    );
    const beforeDeletion = h.clock.now();
    h.clock.advance(60_000);
    const deleted = await h.run<{ deleted_at: string | null; body: string | null }>(
      "delete-comment",
      "requester",
      { comment_id: top.id },
    );
    expect(deleted.deleted_at).not.toBeNull();
    expect(deleted.body).toBeNull();
    // A deleted Comment has no body in any read, as the Audit package shows it.
    type Listed = { items: { id: string; body: string | null; deleted_at: string | null }[] };
    const after = await h.run<Listed>("list-comments", "reviewer", { record_id: record.id });
    expect(after.items.map((c) => [c.id, c.body])).toEqual([[top.id, null]]);
    const then = await h.run<Listed>("list-comments", "reviewer", {
      record_id: record.id,
      as_of: beforeDeletion.toISOString(),
    });
    expect(then.items.map((c) => [c.body, c.deleted_at])).toEqual([["Preferred vendor.", null]]);
    await h.run("delete-comment", "reviewer", { comment_id: reply.id });
    const replied = await h.run<Listed>("list-comment-replies", "requester", {
      comment_id: top.id,
    });
    expect(replied.items.map((c) => c.body)).toEqual([null]);
    const repliedThen = await h.run<Listed>("list-comment-replies", "requester", {
      comment_id: top.id,
      as_of: beforeDeletion.toISOString(),
    });
    expect(repliedThen.items.map((c) => c.body)).toEqual(["Agreed."]);
    await expect(h.run("create-comment", "requester", { body: "no subject" })).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid"),
    );
  });

  it("lists a case's every comment in thread order with replies, now and as of an instant", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Replies" })).case.id;
    const top = await h.run<{ id: string }>("create-comment", "requester", {
      case_id: caseId,
      body: "Top.",
    });
    h.clock.advance(1_000);
    const before = h.clock.now();
    h.clock.advance(1_000);
    const reply = await h.run<{ id: string }>("create-comment", "admin", {
      case_id: caseId,
      parent_comment_id: top.id,
      body: "Reply.",
    });
    const second = await h.run<{ id: string }>("create-comment", "admin", {
      case_id: caseId,
      body: "Second.",
    });
    const ids = async (input: Record<string, unknown>) =>
      (
        await h.run<{ items: { id: string }[] }>("list-comments", "requester", {
          case_id: caseId,
          ...input,
        })
      ).items.map((c) => c.id);
    expect(await ids({})).toEqual([top.id, second.id]);
    expect(await ids({ replies: true })).toEqual([top.id, reply.id, second.id]);
    expect(await ids({ replies: "true", as_of: before.toISOString() })).toEqual([top.id]);
    await expect(
      h.run("create-comment", "admin", {
        case_id: caseId,
        parent_comment_id: reply.id,
        body: "Deeper.",
      }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "invalid") &&
        (e.details.issues as { path: string[] }[])[0]?.path.join(".") === "parent_comment_id",
    );
  });

  it("trims a body, and refuses a blank one or one past 10,000 characters", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Lengths" })).case.id;
    const post = (body: string) =>
      h.run<{ body: string }>("create-comment", "requester", { case_id: caseId, body });
    expect((await post("  **Markdown**, kept as typed.\n")).body).toBe(
      "**Markdown**, kept as typed.",
    );
    const at = (message: string) => (e: unknown) =>
      isServiceError(e, "invalid") &&
      (e.details.issues as { path: string[]; message: string }[]).some(
        (i) => i.path.join(".") === "body" && i.message === message,
      );
    await expect(post(" \n ")).rejects.toSatisfy(at("Write a comment first."));
    // Past markdown's nesting limit nothing would render.
    await expect(post(`${">".repeat(50)} deep`)).rejects.toSatisfy(at("Write a comment first."));
    await expect(post("x".repeat(10_001))).rejects.toSatisfy(
      at("A comment can be up to 10,000 characters."),
    );
    expect((await post("x".repeat(10_000))).body).toHaveLength(10_000);
  });

  it("lets whoever manages the project delete another's comment, naming who deleted it", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Moderated" })).case.id;
    const mine = await h.run<{ id: string }>("create-comment", "requester", {
      case_id: caseId,
      body: "Off topic.",
    });
    await expect(h.run("delete-comment", "reviewer", { comment_id: mine.id })).rejects.toSatisfy(
      (e) => isServiceError(e, "not_found"),
    );
    const deleted = await h.run<{ deleted_by_actor_id: string; body: string | null }>(
      "delete-comment",
      "admin",
      { comment_id: mine.id },
    );
    expect(deleted).toMatchObject({ deleted_by_actor_id: h.people.admin.id, body: null });
    await expect(h.run("delete-comment", "requester", { comment_id: mine.id })).rejects.toSatisfy(
      (e) => isServiceError(e, "not_found"),
    );
    const own = await h.run<{ id: string }>("create-comment", "requester", {
      case_id: caseId,
      body: "Mine.",
    });
    expect(
      (
        await h.run<{ deleted_by_actor_id: string }>("delete-comment", "requester", {
          comment_id: own.id,
        })
      ).deleted_by_actor_id,
    ).toBe(h.people.requester.id);
  });

  it("lets an author whose role was reduced to reading delete nothing", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Reduced" })).case.id;
    const mine = await h.run<{ id: string }>("create-comment", "approver", {
      case_id: caseId,
      body: "Mine.",
    });
    const grants = await h.run<{ items: { id: string }[] }>("list-role-grants", "admin", {
      member_id: h.people.approver.memberId,
      limit: 100,
    });
    for (const g of grants.items) await h.run("revoke-role", "admin", { role_grant_id: g.id });
    await h.grantRole("approver", "Viewer");
    await expect(h.run("delete-comment", "approver", { comment_id: mine.id })).rejects.toSatisfy(
      (e) => isServiceError(e, "not_permitted"),
    );
  });

  it("posts and deletes no comment in an archived project", async () => {
    const project = await h.run<{ id: string }>("create-project", "admin", { name: "Quiet shop" });
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: project.id,
      name: "Site",
      plural_name: "Sites",
      slug: "site",
    });
    const record = await h.run<{ id: string }>("create-record", "admin", {
      object_id: object.id,
      values: {},
    });
    const kept = await h.run<{ id: string }>("create-comment", "admin", {
      record_id: record.id,
      body: "Before the archive.",
    });
    await h.run("archive-project", "admin", { project_id: project.id });
    const archived = (e: unknown) =>
      isServiceError(e, "refused") && e.message.startsWith("Quiet shop is archived");
    await expect(
      h.run("create-comment", "admin", { record_id: record.id, body: "After." }),
    ).rejects.toSatisfy(archived);
    await expect(h.run("delete-comment", "admin", { comment_id: kept.id })).rejects.toSatisfy(
      archived,
    );
  });

  it("shows the emailed page the latest threads, rendered from the stored markdown", async () => {
    const submitted = await h.submittedPurchase({ vendor: "Discussed" });
    const top = await h.run<{ id: string }>("create-comment", "requester", {
      case_id: submitted.id,
      body: `**Please** see, @[Ada](actor:${h.people.reviewer.id}).`,
    });
    await h.run("create-comment", "reviewer", {
      case_id: submitted.id,
      parent_comment_id: top.id,
      body: "Seen.",
    });
    const gone = await h.run<{ id: string }>("create-comment", "reviewer", {
      case_id: submitted.id,
      body: "Wrong case.",
    });
    await h.run("delete-comment", "admin", { comment_id: gone.id });
    for (let n = 0; n < 19; n++) {
      await h.run("create-comment", "requester", { case_id: submitted.id, body: `Note ${n}.` });
    }
    await h.drain();
    const { link, secret } = await h.linkFor("reviewer", "Budget review is waiting on you.");
    const page = await h.service.emailLanding(link, secret);
    expect(page.earlier).toBe(2);
    expect(page.comments).toHaveLength(20);
    expect(page.comments[0]).toMatchObject({
      body: null,
      deletedBy: "Avery Admin",
      replies: [],
    });
    expect(page.comments.at(-1)).toMatchObject({ body: "Note 18.", author: "Riley Requester" });
    expect(page.names[h.people.reviewer.id]).toBe("Rowan Reviewer");
  });

  it("lists the audit log for those who may read it", async () => {
    await h.run("create-process", "admin", {
      project_id: h.organization.projectId,
      object_id: h.organization.partyObjectId,
      name: "P",
      slug: "p",
    });
    const events = await h.run<{ items: { kind: string }[] }>("list-audit-events", "admin", {});
    expect(Array.isArray(events.items)).toBe(true);
    await expect(h.run("list-audit-events", "requester", {})).rejects.toSatisfy((e) =>
      isServiceError(e, "not_permitted"),
    );
  });
});
