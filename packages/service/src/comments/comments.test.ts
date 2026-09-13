import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
    const deleted = await h.run<{ deleted_at: string | null }>("delete-comment", "requester", {
      comment_id: top.id,
    });
    expect(deleted.deleted_at).not.toBeNull();
    await expect(h.run("create-comment", "requester", { body: "no subject" })).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid"),
    );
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
