import { randomUUID } from "node:crypto";
import { uuidv7 } from "@ofrecord/db/ids";
import { mentionMarkdown } from "@ofrecord/schemas/comment-text";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBundle } from "../audit-package/bundle.ts";
import { isServiceError } from "../errors.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotFound,
  isNotPermitted,
} from "../testing/harness.ts";

describe.skipIf(!hasDatabase())("comments", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("shows a record's comments to whoever reads the record, and leaves an organization's to their authors", async () => {
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Store",
      plural_name: "Stores",
      slug: "store",
    });
    const record = (person: "admin" | "requester") =>
      h.run<{ id: string }>("create-record", person, { object_id: object.id, values: {} });
    const theirs = await record("admin");
    const mine = await record("requester");
    await expect(h.run("list-comments", "requester", { record_id: theirs.id })).rejects.toSatisfy(
      isNotFound,
    );
    await expect(
      h.run("create-comment", "requester", { id: uuidv7(), record_id: theirs.id, body: "Hi." }),
    ).rejects.toSatisfy(isNotFound);
    const posted = await h.run<{ id: string }>("create-comment", "requester", {
      id: uuidv7(),
      record_id: mine.id,
      body: "Mine.",
    });
    const listed = await h.run<{ items: { id: string }[] }>("list-comments", "requester", {
      record_id: mine.id,
    });
    expect(listed.items.map((c) => c.id)).toEqual([posted.id]);

    // On a record of no project, managing every project deletes no one else's comment.
    await h.grantRole("reviewer", "Contributor", null);
    const party = await h.run<{ id: string }>("create-record", "reviewer", {
      object_id: h.organization.partyObjectId,
      values: { name: "Acme" },
    });
    const said = await h.run<{ id: string }>("create-comment", "reviewer", {
      id: uuidv7(),
      record_id: party.id,
      body: "Org-wide.",
    });
    await expect(h.run("delete-comment", "admin", { comment_id: said.id })).rejects.toSatisfy(
      isNotFound,
    );
  });

  it("resolves and reopens a thread on its first comment, kept so it reads as it stood (CMP-6)", async () => {
    type Row = {
      id: string;
      resolved_at: string | null;
      resolved_by_actor_id: string | null;
    };
    const started = await h.startPurchase({ amount: "500", vendor: "Resolve" });
    const caseId = started.case.id;
    const first = await h.run<Row>("create-comment", "requester", {
      id: uuidv7(),
      case_id: caseId,
      body: "Is this the only quote?",
    });
    const reply = await h.run<Row>("create-comment", "admin", {
      id: uuidv7(),
      case_id: caseId,
      parent_comment_id: first.id,
      body: "Yes.",
    });
    expect(first.resolved_at).toBeNull();
    const before = h.clock.now();
    h.clock.advance(60_000);
    // Anyone who writes on the case resolves it, not only its author.
    const resolved = await h.run<Row>("resolve-comment", "admin", {
      comment_id: first.id,
      resolved: true,
    });
    expect(resolved.resolved_at).not.toBeNull();
    expect(resolved.resolved_by_actor_id).toBe(h.people.admin.id);
    // Again changes nothing; a reply is no thread's first comment.
    const again = await h.run<Row>("resolve-comment", "admin", {
      comment_id: first.id,
      resolved: true,
    });
    expect(again.resolved_at).toBe(resolved.resolved_at);
    await expect(
      h.run("resolve-comment", "admin", { comment_id: reply.id, resolved: true }),
    ).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    const listed = await h.run<{ items: Row[] }>("list-comments", "requester", { case_id: caseId });
    expect(listed.items.find((c) => c.id === first.id)?.resolved_by_actor_id).toBe(
      h.people.admin.id,
    );
    // As of before, it was open; reopened, it is open now, and both acts are in the audit log.
    const then = await h.run<{ items: Row[] }>("list-comments", "requester", {
      case_id: caseId,
      as_of: before.toISOString(),
    });
    expect(then.items.find((c) => c.id === first.id)?.resolved_at).toBeNull();
    h.clock.advance(60_000);
    const reopened = await h.run<Row>("resolve-comment", "requester", {
      comment_id: first.id,
      resolved: false,
    });
    expect(reopened.resolved_at).toBeNull();
    const types = await h.sql("admin", (tx) =>
      tx.execute(
        sql`SELECT type FROM events WHERE subject_id = ${first.id} AND type LIKE 'comment.%resolved' ORDER BY sequence`,
      ),
    );
    expect(types.rows.map((r) => (r as { type: string }).type)).toEqual([
      "comment.resolved",
      "comment.unresolved",
    ]);
  });

  it("reopens a resolved thread on a reply, so no new word is folded away (review B1)", async () => {
    type Row = { id: string; resolved_at: string | null };
    const started = await h.startPurchase({ amount: "500", vendor: "Reply reopens" });
    const first = await h.run<Row>("create-comment", "approver", {
      id: uuidv7(),
      case_id: started.case.id,
      body: "Is this the only quote?",
    });
    await h.run("resolve-comment", "reviewer", { comment_id: first.id, resolved: true });
    h.clock.advance(1_000);
    await h.run("create-comment", "requester", {
      id: uuidv7(),
      case_id: started.case.id,
      parent_comment_id: first.id,
      body: "The vendor raised the price.",
    });
    const listed = await h.run<{ items: Row[] }>("list-comments", "approver", {
      case_id: started.case.id,
    });
    expect(listed.items.find((c) => c.id === first.id)?.resolved_at).toBeNull();
    const types = await h.sql("admin", (tx) =>
      tx.execute(
        sql`SELECT type FROM events WHERE subject_id = ${first.id} AND type LIKE 'comment.%resolved' ORDER BY sequence`,
      ),
    );
    expect(types.rows.map((r) => (r as { type: string }).type)).toEqual([
      "comment.resolved",
      "comment.unresolved",
    ]);
  });

  it("writes one resolve and one event when two who are not managers press at once (review S1)", async () => {
    const started = await h.startPurchase({ amount: "500", vendor: "Resolve race" });
    const first = await h.run<{ id: string }>("create-comment", "requester", {
      id: uuidv7(),
      case_id: started.case.id,
      body: "Who signs this?",
    });
    await Promise.all(
      (["reviewer", "approver"] as const).map((person) =>
        h.run("resolve-comment", person, { comment_id: first.id, resolved: true }),
      ),
    );
    const counts = await h.sql("admin", (tx) =>
      tx.execute(
        sql`SELECT (SELECT count(*) FROM comment_resolutions WHERE comment_id = ${first.id})::int AS rows,
                   (SELECT count(*) FROM events WHERE subject_id = ${first.id} AND type = 'comment.resolved')::int AS events`,
      ),
    );
    expect(counts.rows[0]).toEqual({ rows: 1, events: 1 });
  });

  it("resolves a thread whose first comment was deleted, since it still heads its thread", async () => {
    const started = await h.startPurchase({ amount: "500", vendor: "Deleted root" });
    const first = await h.run<{ id: string }>("create-comment", "requester", {
      id: uuidv7(),
      case_id: started.case.id,
      body: "Withdrawn.",
    });
    await h.run("delete-comment", "requester", { comment_id: first.id });
    const resolved = await h.run<{ resolved_at: string | null }>("resolve-comment", "approver", {
      comment_id: first.id,
      resolved: true,
    });
    expect(resolved.resolved_at).not.toBeNull();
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
    expect(top.channel).toBe("api");
    const reply = await h.run<{ id: string; parent_comment_id: string }>(
      "create-comment",
      "reviewer",
      { record_id: record.id, parent_comment_id: top.id, body: "Agreed." },
    );
    expect(reply.parent_comment_id).toBe(top.id);
    const other = await h.run<{ id: string }>("create-record", "requester", {
      object_id: object.id,
      values: {},
    });
    await expect(
      h.run("create-comment", "reviewer", {
        record_id: other.id,
        parent_comment_id: top.id,
        body: "Elsewhere.",
      }),
    ).rejects.toSatisfy(isNotFound);
    const list = await h.run<{ items: { id: string }[] }>("list-comments", "reviewer", {
      record_id: record.id,
    });
    expect(list.items.map((c) => c.id)).toEqual([top.id]);
    const replies = await h.run<{ items: { id: string }[] }>("list-comment-replies", "reviewer", {
      comment_id: top.id,
    });
    expect(replies.items.map((c) => c.id)).toEqual([reply.id]);
    await expect(h.run("delete-comment", "reviewer", { comment_id: top.id })).rejects.toSatisfy(
      isNotFound,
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
    await expect(h.run("delete-comment", "requester", { comment_id: top.id })).rejects.toSatisfy(
      isNotFound,
    );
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
      at("A comment is at most 10,000 characters."),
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
      isNotFound,
    );
    const deleted = await h.run<{ deleted_by_actor_id: string; body: string | null }>(
      "delete-comment",
      "admin",
      { comment_id: mine.id },
    );
    expect(deleted).toMatchObject({ deleted_by_actor_id: h.people.admin.id, body: null });
    await expect(h.run("delete-comment", "requester", { comment_id: mine.id })).rejects.toSatisfy(
      isNotFound,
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
      isNotPermitted,
    );
    await expect(
      h.run("create-comment", "approver", { case_id: caseId, body: "Read only." }),
    ).rejects.toSatisfy(isNotPermitted);
  });

  it("posts, changes, and deletes no comment in an archived project", async () => {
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
    await expect(
      h.run("update-comment", "admin", { comment_id: kept.id, body: "Changed." }),
    ).rejects.toSatisfy(archived);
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
    expect(page.earlierText).toBe("2 earlier comments are not shown.");
    expect(page.comments).toHaveLength(20);
    expect(page.comments[0]).toMatchObject({
      body: null,
      deletedBy: "Avery Admin",
      replies: [],
    });
    expect(page.comments.at(-1)).toMatchObject({ body: "Note 18.", author: "Riley Requester" });
    expect(page.names(h.people.reviewer.id)).toBe("Rowan Reviewer");
  });

  it("changes only its author's live comment, keeping every body, now and as of an instant", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Edited" })).case.id;
    const first = await h.run<{ id: string; edited_at: string | null }>(
      "create-comment",
      "requester",
      { case_id: caseId, body: "First words." },
    );
    expect(first.edited_at).toBeNull();
    const id = first.id;
    await expect(
      h.run("update-comment", "admin", { comment_id: id, body: "Not mine." }),
    ).rejects.toSatisfy(isNotFound);
    const before = h.clock.now();
    h.clock.advance(60_000);
    const same = await h.run<{ edited_at: string | null }>("update-comment", "requester", {
      comment_id: id,
      body: " First words. ",
    });
    expect(same.edited_at).toBeNull();
    const changed = await h.run<{ body: string; edited_at: string | null }>(
      "update-comment",
      "requester",
      { comment_id: id, body: "Better words." },
    );
    expect(changed).toMatchObject({
      body: "Better words.",
      edited_at: h.clock.now().toISOString(),
    });
    type Versions = { items: { body: string; created_at: string }[] };
    const versions = await h.run<Versions>("list-comment-versions", "reviewer", { comment_id: id });
    expect(versions.items.map((v) => v.body)).toEqual(["Better words.", "First words."]);
    const then = await h.run<Versions>("list-comment-versions", "reviewer", {
      comment_id: id,
      as_of: before.toISOString(),
    });
    expect(then.items.map((v) => v.body)).toEqual(["First words."]);
    type Listed = { items: { body: string | null; edited_at: string | null }[] };
    const listedThen = await h.run<Listed>("list-comments", "reviewer", {
      case_id: caseId,
      as_of: before.toISOString(),
    });
    expect(listedThen.items).toMatchObject([{ body: "First words.", edited_at: null }]);
    const events = await h.sql("admin", (tx) =>
      tx.execute(sql`SELECT type FROM events WHERE subject_id = ${id} ORDER BY sequence`),
    );
    expect(events.rows.map((r) => r.type)).toEqual(["comment.created", "comment.updated"]);
    h.clock.advance(60_000);
    const beforeDeletion = h.clock.now();
    h.clock.advance(60_000);
    await h.run("delete-comment", "requester", { comment_id: id });
    await expect(
      h.run("update-comment", "requester", { comment_id: id, body: "Too late." }),
    ).rejects.toSatisfy(isNotFound);
    // Deleted, it shows no body and no earlier one; as of before, it reads whole.
    expect(
      (await h.run<Listed>("list-comments", "reviewer", { case_id: caseId })).items,
    ).toMatchObject([{ body: null, edited_at: null }]);
    expect(
      (await h.run<Versions>("list-comment-versions", "reviewer", { comment_id: id })).items,
    ).toEqual([]);
    expect(
      (
        await h.run<Versions>("list-comment-versions", "reviewer", {
          comment_id: id,
          as_of: beforeDeletion.toISOString(),
        })
      ).items,
    ).toHaveLength(2);
    // The package prints the edit and the earlier body, and every version in its CSV.
    const bundle = await h.sql("admin", (tx) =>
      buildBundle(tx, { caseId, projectId: h.organization.projectId, asOf: beforeDeletion }),
    );
    expect(bundle.cases[0]?.comments[0]).toMatchObject({
      body: "Better words.",
      edited_at: changed.edited_at,
      versions: [{ body: "First words." }],
    });
  });

  it("orders edits made at one instant, and records none after a deletion", async () => {
    const caseId = (await h.startPurchase({ amount: "10", vendor: "Raced" })).case.id;
    const post = () =>
      h.run<{ id: string }>("create-comment", "requester", { case_id: caseId, body: "One." });
    const edit = (id: string, body: string) =>
      h.run("update-comment", "requester", { comment_id: id, body });
    // Counted in the database, whose instants hold microseconds.
    const counts = (id: string) =>
      h.sql("admin", async (tx) => {
        const [row] = (
          await tx.execute(
            sql`SELECT count(DISTINCT v.created_at)::int AS instants, count(*) FILTER (WHERE v.created_at > c.deleted_at)::int AS after,
                  (array_agg(v.body ORDER BY v.created_at DESC))[1] AS newest
                FROM comment_versions v JOIN comments c ON c.id = v.comment_id WHERE c.id = ${id}`,
          )
        ).rows;
        return row as { instants: number; after: number; newest: string };
      });
    // The clock stands still, so both edits read one instant; each still follows the body before.
    const edited = await post();
    await Promise.all([edit(edited.id, "Two."), edit(edited.id, "Three.")]);
    const { instants, newest } = await counts(edited.id);
    expect(instants).toBe(3);
    const listed = await h.run<{ items: { id: string; body: string }[] }>(
      "list-comments",
      "admin",
      {
        case_id: caseId,
      },
    );
    expect(listed.items.find((c) => c.id === edited.id)?.body).toBe(newest);
    const deleted = await post();
    await Promise.allSettled([
      h.run("delete-comment", "requester", { comment_id: deleted.id }),
      edit(deleted.id, "During."),
    ]);
    expect((await counts(deleted.id)).after).toBe(0);
  });

  it("mentions on cases alone, and only people who can read the case", async () => {
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Depot",
      plural_name: "Depots",
      slug: "depot",
    });
    const record = await h.run<{ id: string }>("create-record", "requester", {
      object_id: object.id,
      values: {},
    });
    const atBody = (message: string) => (e: unknown) =>
      isServiceError(e, "invalid") &&
      (e.details.issues as { path: string[]; message: string }[]).some(
        (i) => i.path.join(".") === "body" && i.message === message,
      );
    const mention = mentionMarkdown("Rowan Reviewer", h.people.reviewer.id);
    await expect(
      h.run("create-comment", "requester", { record_id: record.id, body: `Hi ${mention}` }),
    ).rejects.toSatisfy(atBody("Mentions are for comments on a case."));
    const plain = await h.run<{ id: string }>("create-comment", "requester", {
      record_id: record.id,
      body: "No one named.",
    });
    await expect(
      h.run("update-comment", "requester", { comment_id: plain.id, body: `Now ${mention}` }),
    ).rejects.toSatisfy(atBody("Mentions are for comments on a case."));
    // An Actor of another Organization reads nothing here.
    const other = await createHarness();
    try {
      const caseId = (await h.startPurchase({ amount: "10", vendor: "Strangers" })).case.id;
      const stranger = mentionMarkdown("Avery", other.people.admin.id);
      await expect(
        h.run("create-comment", "requester", { case_id: caseId, body: `Hi ${stranger}` }),
      ).rejects.toSatisfy(atBody("Someone cannot see this case."));
    } finally {
      await other.close();
    }
  });
});
