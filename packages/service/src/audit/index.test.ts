import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase, isNotPermitted } from "../testing/harness.ts";

type Event = {
  id: string;
  kind: string;
  actor_id: string | null;
  affected_actor_id: string | null;
  subject_id: string | null;
  text: string;
};
type Listed = { items: Event[]; next_cursor: string | null };

describe.skipIf(!hasDatabase())("the audit log", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  const list = (input: Record<string, unknown>, person: "admin" | "reviewer" = "admin") =>
    h.run<Listed>("list-audit-events", person, input);
  const reads = () =>
    h.sql("system", (tx) =>
      rows<{ actor_id: string; detail: { filters: Record<string, unknown> } }>(
        tx,
        sql`SELECT actor_id, detail FROM audit_events WHERE kind = 'audit_log.read' ORDER BY id`,
      ),
    );

  it("lists the audit log for those who may read it, by kind, window, and page", async () => {
    const projects: string[] = [];
    const at: string[] = [];
    for (const name of ["Audit one", "Audit two", "Audit three"]) {
      h.clock.advance(1_000);
      at.push(h.clock.now().toISOString());
      projects.push((await h.run<{ id: string }>("create-project", "admin", { name })).id);
    }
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
    await expect(h.run("list-audit-events", "requester", {})).rejects.toSatisfy(isNotPermitted);
  });

  it("finds who acted, on whom, an act on one's own item, and words, newest first, each in a sentence", async () => {
    const at = h.clock.now().toISOString();
    h.clock.advance(1_000);
    // The admin grants themselves a role, and the reviewer one: Ramp's "Acted on own item" finds the first.
    await h.grantRole("admin", "Viewer");
    h.clock.advance(1_000);
    await h.grantRole("reviewer", "Viewer");
    const own = await list({ from: at, own: true });
    expect(own.items.map((e) => [e.kind, e.affected_actor_id])).toEqual([
      ["role.granted", h.people.admin.id],
    ]);
    expect(own.items[0]?.text).toMatch(/^Granted Viewer in .+ to Avery Admin\.$/);
    const toReviewer = await list({ from: at, affected_actor_id: h.people.reviewer.id });
    expect(toReviewer.items.map((e) => e.kind)).toEqual(["role.granted"]);
    expect(
      (await list({ from: at, actor_id: h.people.reviewer.id, kind: "role.granted" })).items,
    ).toEqual([]);
    // Words match the names of whom it was done to, and the kind.
    expect((await list({ from: at, q: "Rowan", kind: "role.granted" })).items).toHaveLength(1);
    expect((await list({ from: at, q: "no such words" })).items).toEqual([]);
    const newest = await list({ from: at, kind: "role.granted", direction: "desc" });
    expect(newest.items.map((e) => e.affected_actor_id)).toEqual([
      h.people.reviewer.id,
      h.people.admin.id,
    ]);
    // A desc cursor is not an asc one.
    await expect(
      list({
        kind: "role.granted",
        direction: "asc",
        cursor: (await list({ kind: "role.granted", direction: "desc", limit: 1 })).next_cursor,
      }),
    ).rejects.toThrow("That cursor is not valid.");
  });

  it("records each reader's read of it once in ten minutes, with the filters, before anything is read", async () => {
    await h.grantRole("reviewer", "Admin", null);
    const before = (await reads()).length;
    await list({ kind: "role.granted" }, "reviewer");
    await list({ q: "again" }, "reviewer");
    const first = await list({ limit: 1 }, "reviewer");
    // Paging on records nothing more.
    await list({ limit: 1, cursor: first.next_cursor }, "reviewer");
    const recorded = (await reads()).slice(before);
    expect(recorded).toEqual([
      { actor_id: h.people.reviewer.id, detail: { filters: { kind: "role.granted" } } },
    ]);
    h.clock.advance(10 * 60_000 + 1);
    await list({ q: "later" }, "reviewer");
    expect((await reads()).slice(before).map((r) => r.detail.filters)).toEqual([
      { kind: "role.granted" },
      { q: "later" },
    ]);
  });

  it("export-audit-log records the export with its filters and count, then builds it in the background", async () => {
    const asked = await h.run<{ export_id: string; count: number }>("export-audit-log", "admin", {
      kind: "role.granted",
    });
    expect(asked.count).toBeGreaterThan(0);
    const [recorded] = await h.auditDetails<{ filters: Record<string, unknown>; count: number }>(
      "audit_log.exported",
      asked.export_id,
    );
    expect(recorded).toMatchObject({ filters: { kind: "role.granted" }, count: asked.count });
    expect(recorded?.filters.until).toBeTypeOf("string");
    await h.drain();
    const ready = await h.run<{ status: string; counts: Record<string, number>; sha256: string }>(
      "get-export",
      "admin",
      { export_id: asked.export_id },
    );
    expect(ready).toMatchObject({ status: "ready", counts: { events: asked.count } });
    await expect(h.run("export-audit-log", "requester", {})).rejects.toSatisfy(isNotPermitted);
  });
});
