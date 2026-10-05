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
    ).rejects.toSatisfy((e) => isServiceError(e, "not_found"));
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
    await expect(h.run("delete-comment", "requester", { comment_id: top.id })).rejects.toSatisfy(
      (e) => isServiceError(e, "not_found"),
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
    // The author needs write access still: a reviewer who now only reads is refused.
    await h.revokeGrants("reviewer");
    await h.grantRole("reviewer", "Viewer");
    await expect(h.run("delete-comment", "reviewer", { comment_id: reply.id })).rejects.toSatisfy(
      (e) => isServiceError(e, "not_permitted"),
    );
    await expect(
      h.run("create-comment", "reviewer", { record_id: record.id, body: "Read only." }),
    ).rejects.toSatisfy((e) => isServiceError(e, "not_permitted"));
    await h.revokeGrants("reviewer");
    await h.grantRole("reviewer", "Contributor");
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

  it("lists the audit log for those who may read it, by kind, window, and page", async () => {
    type Listed = {
      items: { kind: string; subject_id: string | null }[];
      next_cursor: string | null;
    };
    const projects: string[] = [];
    const at: string[] = [];
    for (const name of ["Audit one", "Audit two", "Audit three"]) {
      h.clock.advance(1_000);
      at.push(h.clock.now().toISOString());
      projects.push((await h.run<{ id: string }>("create-project", "admin", { name })).id);
    }
    const list = (input: Record<string, unknown>) =>
      h.run<Listed>("list-audit-events", "admin", input);
    const subjects = (l: Listed) => l.items.map((e) => e.subject_id);
    const created = await list({ kind: "project.created", from: at[0] });
    expect(created.items.every((e) => e.kind === "project.created")).toBe(true);
    expect(subjects(created)).toEqual(projects);
    expect(subjects(await list({ kind: "role.granted", from: at[0] }))).toEqual([]);
    // From is inclusive, until exclusive.
    expect(subjects(await list({ kind: "project.created", from: at[0], until: at[1] }))).toEqual([
      projects[0],
    ]);
    const first = await list({ kind: "project.created", from: at[0], limit: 1 });
    expect(subjects(first)).toEqual([projects[0]]);
    expect(first.next_cursor).not.toBeNull();
    const second = await list({
      kind: "project.created",
      from: at[0],
      limit: 1,
      cursor: first.next_cursor,
    });
    expect(subjects(second)).toEqual([projects[1]]);
    await expect(h.run("list-audit-events", "requester", {})).rejects.toSatisfy((e) =>
      isServiceError(e, "not_permitted"),
    );
  });
});
