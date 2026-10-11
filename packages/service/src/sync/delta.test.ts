import type { SyncRow } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { newestEventSequence } from "../events.ts";
import type { CallerContext } from "../registry/definition.ts";
import { createHarness, type Harness, hasDatabase, type Person } from "../testing/harness.ts";

/**
 * The change feed's read side (ADR 0012; docs/api-surface.md, Sync): every response's sync id, and
 * `get-sync-delta`'s events, rows, and tombstones, read as the caller under row-level security.
 */
type Delta = {
  events: { sync_id: string; type: string; subject_id: string; case_id: string | null }[];
  rows: SyncRow[];
  tombstones: { model: string; id: string }[];
  sync_id: string;
  has_more: boolean;
};

const definition = {
  filters: { final_state: "active" },
  sort: "updated",
  direction: "desc",
  group: "none",
  columns: ["number", "title"],
};

describe.skipIf(!hasDatabase())("the change feed", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;
  let objectId: string;
  beforeAll(async () => {
    h = await createHarness();
    ({ projectId, processId, objectId } = await h.installPurchaseRequest());
  });
  afterAll(async () => {
    await h.close();
  });

  const newest = async () =>
    (await newestEventSequence(h.db, {
      organizationId: h.organization.organizationId,
      actorId: h.people.admin.id,
    })) ?? 0;
  const delta = (person: Person | CallerContext, after: number | string, limit?: number) =>
    h.run<Delta>("get-sync-delta", person, {
      after: String(after),
      ...(limit ? { limit } : {}),
    });
  /** Every page of the delta after `after`, as one. */
  const deltaAll = async (person: Person | CallerContext, after: number) => {
    const all: Delta = { events: [], rows: [], tombstones: [], sync_id: "", has_more: false };
    let from = String(after);
    for (;;) {
      const page = await delta(person, from, 500);
      all.events.push(...page.events);
      all.rows.push(...page.rows);
      all.tombstones.push(...page.tombstones);
      all.sync_id = page.sync_id;
      if (!page.has_more) return all;
      from = page.sync_id;
    }
  };
  const rowOf = (d: Delta, model: string, id: string) =>
    d.rows.find((r) => r.model === model && r.id === id);
  const view = (person: Person, shared: boolean) =>
    h.run<{ id: string }>("create-view", person, {
      project_id: projectId,
      name: `View ${Math.random()}`,
      definition,
      is_shared: shared,
    });

  it("answers each response's sync id: a write's own last event, else the newest", async () => {
    const before = await newest();
    const read = await h.runFull("list-projects", "requester", {});
    expect(read.syncId).toBe(before);
    const started = await h.runFull<{ case: { id: string } }>("start-case", "requester", {
      project_id: projectId,
      process_id: processId,
      intake_values: { amount: { amount: "12", currency: "USD" }, vendor: "Acme", reason: "Paper" },
    });
    expect(started.syncId).toBeGreaterThan(before);
    expect(started.syncId).toBe(await newest());
    // A write that changes no row a client holds answers the newest it found.
    const marked = await h.runFull("mark-case-read", "requester", {
      project_id: projectId,
      case_id: started.body.case.id,
      read_through: h.clock.now().toISOString(),
    });
    expect(marked.syncId).toBe(started.syncId);
  });

  it("answers the events after a sync id with the rows they name as the caller reads them", async () => {
    const after = await newest();
    const started = await h.startPurchase({ amount: "30000", vendor: "Globex" });
    const caseId = started.case.id;
    const d = await deltaAll("requester", after);
    expect(d.events.map((e) => e.type)).toContain("case.command_applied");
    expect(d.events.every((e) => Number(e.sync_id) > after)).toBe(true);
    expect(Number(d.sync_id)).toBe(await newest());
    // The case's row is the one `list-cases` answers the requester.
    const listed = await h.run<{ items: { id: string }[] }>("list-cases", "requester", {
      project_id: projectId,
      final_state: "active",
      limit: 200,
    });
    expect(rowOf(d, "case", caseId)?.data).toEqual(listed.items.find((c) => c.id === caseId));
    // Each Assignment it opened is named and read as `list-assignments` answers it.
    const opened = d.events.filter((e) => e.type === "assignment.created" && e.case_id === caseId);
    expect(opened.length).toBeGreaterThan(0);
    for (const e of opened) expect(rowOf(d, "assignment", e.subject_id)).toBeDefined();
    expect(d.tombstones).toEqual([]);
  });

  it("answers a snooze's event, and the row with its time, to the member whose snooze it is alone", async () => {
    const c = await h.submittedPurchase();
    const row = (
      await h.runAll<{
        items: { id: string; case_id: string; requirement_id: string }[];
        next_cursor: string | null;
      }>("list-assignments", "reviewer", { mine: true })
    )
      .flatMap((p) => p.items)
      .find((r) => r.case_id === c.id && r.requirement_id === "legal");
    if (!row) throw new Error("no legal row");
    const from = await newest();
    const until = new Date(h.clock.now().getTime() + 3 * 3_600_000).toISOString();
    await h.run("snooze-assignment", "reviewer", { assignment_id: row.id, until });
    const snoozes = (d: Delta) => d.events.filter((e) => e.type === "assignment.snoozed");
    const theirs = await deltaAll("reviewer", from);
    expect(snoozes(theirs).map((e) => e.subject_id)).toEqual([row.id]);
    expect(rowOf(theirs, "assignment", row.id)?.data).toMatchObject({ snoozed_until: until });
    // The admin reads the case, but not whose row was snoozed, nor the row for it.
    const admin = await deltaAll("admin", from);
    expect(snoozes(admin)).toEqual([]);
    expect(rowOf(admin, "assignment", row.id)).toBeUndefined();
  });

  it("pages by limit, each page's sync id where the next begins", async () => {
    const after = await newest();
    await h.startPurchase({ amount: "40", vendor: "Initech" });
    const first = await delta("requester", after, 1);
    expect(first.events).toHaveLength(1);
    expect(first.has_more).toBe(true);
    expect(first.sync_id).toBe(first.events[0]?.sync_id);
    const rest = await deltaAll("requester", Number(first.sync_id));
    expect(rest.events.length).toBeGreaterThan(0);
    expect(rest.events.every((e) => Number(e.sync_id) > Number(first.sync_id))).toBe(true);
  });

  it("answers a member who reads nothing of the Project neither events nor rows", async () => {
    const after = await newest();
    const restore = await h.removeMember("approver");
    try {
      const started = await h.startPurchase({ amount: "50", vendor: "Hooli" });
      await h.run("create-comment", "requester", {
        project_id: projectId,
        case_id: started.case.id,
        body: "Sentinel the approver never reads this.",
      });
    } finally {
      await restore();
    }
    await h.revokeGrants("approver");
    const d = await deltaAll("approver", after);
    expect(d.events.filter((e) => e.case_id !== null)).toEqual([]);
    expect(d.rows).toEqual([]);
    expect(JSON.stringify(d)).not.toContain("Sentinel");
  });

  it("keeps a private view's events to its owner, and answers a deleted view as a tombstone", async () => {
    const after = await newest();
    const mine = await view("requester", false);
    const others = await deltaAll("reviewer", after);
    expect(others.events.filter((e) => e.subject_id === mine.id)).toEqual([]);
    expect(rowOf(others, "view", mine.id)).toBeUndefined();
    const own = await deltaAll("requester", after);
    expect(own.events.map((e) => e.type)).toContain("view.created");
    expect(rowOf(own, "view", mine.id)?.data).toMatchObject({ id: mine.id, is_shared: false });

    const deletedAt = await newest();
    await h.run("delete-view", "requester", { project_id: projectId, view_id: mine.id });
    const gone = await deltaAll("requester", deletedAt);
    expect(gone.events.map((e) => e.type)).toEqual(["view.deleted"]);
    expect(gone.tombstones).toEqual([{ model: "view", id: mine.id }]);
    expect(gone.rows).toEqual([]);
  });

  it("tells the Project a shared view went private by a tombstone, never its content", async () => {
    const shared = await view("requester", true);
    const before = await deltaAll("reviewer", 0);
    expect(rowOf(before, "view", shared.id)).toBeDefined();
    const after = await newest();
    await h.run("update-view", "requester", {
      project_id: projectId,
      view_id: shared.id,
      name: "Sentinel private name",
      is_shared: false,
    });
    const d = await deltaAll("reviewer", after);
    expect(d.events.map((e) => e.type)).toEqual(["view.updated"]);
    expect(d.tombstones).toEqual([{ model: "view", id: shared.id }]);
    expect(JSON.stringify(d)).not.toContain("Sentinel");
  });

  it("names a created record, a retitled case, and a renamed document", async () => {
    const after = await newest();
    const party = await h.run<{ id: string }>("create-record", "requester", {
      object_id: objectId,
      values: { amount: { amount: "5", currency: "USD" }, vendor: "Acme" },
    });
    const started = await h.startPurchase({ amount: "60", vendor: "Umbrella" });
    const recordId = started.case.record_id;
    await h.run("update-record", "requester", {
      record_id: recordId,
      values: { vendor: "Umbrella Holdings" },
    });
    const document = await h.run<{ id: string }>("create-document", "requester", {
      project_id: projectId,
      document_type_slug: "quote",
      name: "Quote",
    });
    await h.run("update-document", "requester", { document_id: document.id, name: "Quote 2" });
    const d = await deltaAll("requester", after);
    const types = d.events.map((e) => e.type);
    expect(types).toEqual(
      expect.arrayContaining([
        "record.created",
        "record.updated",
        "case.updated",
        "document.created",
        "document.updated",
      ]),
    );
    expect(rowOf(d, "record", party.id)).toBeDefined();
    expect(rowOf(d, "record", recordId)).toBeDefined();
    expect(rowOf(d, "case", started.case.id)?.data).toMatchObject({ title: "Umbrella Holdings" });
    expect(rowOf(d, "document", document.id)?.data).toMatchObject({ name: "Quote 2" });
    // The document's events are read where it is: a member who reads only their own cases, and
    // neither made it nor reads a case that cites it, sees none of them.
    const other = await h.addMember("olive", "Olive Other", "Requester");
    const others = await deltaAll(other, after);
    expect(others.events.filter((e) => e.subject_id === document.id)).toEqual([]);
    expect(rowOf(others, "document", document.id)).toBeUndefined();
  });

  it("refuses a sync id ahead of the feed, so the client reads everything again", async () => {
    await expect(delta("requester", (await newest()) + 1000)).rejects.toSatisfy((e) =>
      isServiceError(e, "invalid"),
    );
  });
});
