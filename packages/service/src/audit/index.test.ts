import { MAX_EXPORTED_EVENTS } from "@ofrecord/schemas/contracts/audit";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportLimits } from "../exports/limits.ts";
import { rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotPermitted,
  refusedWith,
} from "../testing/harness.ts";
import { audit } from "./log.ts";

type Event = {
  id: string;
  kind: string;
  actor_id: string | null;
  affected_actor_id: string | null;
  subject_kind: string | null;
  subject_id: string | null;
  project_id: string | null;
  subject_name: string | null;
  text: string;
};
type Listed = { items: Event[]; next_cursor: string | null };

describe.skipIf(!hasDatabase())("the audit log", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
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

  it("says what each event is about by name and its Project, a case by its label (SA-3)", async () => {
    await h.installPurchaseRequest();
    const started = await h.startPurchase<{ case: { id: string; number: number } }>({
      amount: "120.00",
    });
    const at = h.clock.now().toISOString();
    h.clock.advance(1_000);
    await h.sql("system", (tx) =>
      audit(
        tx,
        {
          organizationId: h.organization.organizationId,
          actorId: h.people.admin.id,
          now: h.clock.now(),
        },
        {
          kind: "separation.bypassed",
          actorId: h.people.admin.id,
          channel: "web",
          subjectKind: "case",
          subjectId: started.case.id,
          detail: { command: "decide" },
        },
      ),
    );
    const project = (await h.run<{ id: string }>("create-project", "admin", { name: "Audit four" }))
      .id;
    const listed = (await list({ from: at })).items;
    const ofCase = listed.find((e) => e.kind === "separation.bypassed");
    const made = listed.find((e) => e.kind === "project.created");
    expect([ofCase?.subject_kind, ofCase?.project_id, ofCase?.subject_name]).toEqual([
      "case",
      h.organization.projectId,
      `Case ${started.case.number}`,
    ]);
    expect([made?.subject_kind, made?.project_id, made?.subject_name]).toEqual([
      "project",
      project,
      "Audit four",
    ]);
  });

  it("reads an event whose detail holds an id that is not a UUID, naming nothing by it", async () => {
    const at = h.clock.now().toISOString();
    h.clock.advance(1_000);
    // Thirty-six dashes, or digits, once passed the guard, and the cast after it failed the whole read.
    await h.sql("system", (tx) =>
      audit(
        tx,
        {
          organizationId: h.organization.organizationId,
          actorId: h.people.admin.id,
          now: h.clock.now(),
        },
        {
          kind: "role.granted",
          actorId: h.people.admin.id,
          channel: "web",
          detail: { role_id: "-".repeat(36), project_id: "0".repeat(36) },
        },
      ),
    );
    const event = (await list({ from: at })).items.find((e) => e.kind === "role.granted");
    expect(event).toBeDefined();
    expect(event?.project_id).toBeNull();
  });

  it("records each reader's read with its filters, once a sitting, before anything is read", async () => {
    await h.grantRole("reviewer", "Admin", null);
    const before = (await reads()).length;
    await list({ kind: "role.granted" }, "reviewer");
    // The same filters again, and their next page, are the same sitting.
    const first = await list({ kind: "role.granted", limit: 1 }, "reviewer");
    await list({ kind: "role.granted", limit: 1, cursor: first.next_cursor }, "reviewer");
    // Other filters are a read of their own, cursor or not.
    await list({ q: "again", cursor: first.next_cursor }, "reviewer");
    expect((await reads()).slice(before).map((r) => [r.actor_id, r.detail.filters])).toEqual([
      [h.people.reviewer.id, { kind: "role.granted" }],
      [h.people.reviewer.id, { q: "again" }],
    ]);
    h.clock.advance(10 * 60_000 + 1);
    await list({ q: "again" }, "reviewer");
    expect((await reads()).slice(before)).toHaveLength(3);
  });

  it("records a read that comes with a forged cursor and no read before it", async () => {
    const forged = Buffer.from(
      JSON.stringify({ s: "list-audit-events:desc", k: ["ffffffff-ffff-7fff-bfff-ffffffffffff"] }),
    ).toString("base64url");
    const before = (await reads()).filter((r) => r.actor_id === h.people.admin.id).length;
    h.clock.advance(10 * 60_000 + 1);
    await list({ direction: "desc", cursor: forged, actor_id: h.people.approver.id });
    const mine = (await reads()).filter((r) => r.actor_id === h.people.admin.id);
    expect(mine).toHaveLength(before + 1);
    expect(mine.at(-1)?.detail.filters).toEqual({ actor_id: h.people.approver.id });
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
    // Its request and its end are told, so a list of exports shows it while it builds.
    const told = await h.sql("admin", (tx) =>
      rows<{ status: string }>(
        tx,
        sql`SELECT payload->>'status' AS status FROM events
             WHERE type = 'export.changed' AND subject_id = ${asked.export_id} ORDER BY sequence`,
      ),
    );
    expect(told.map((e) => e.status)).toEqual(["queued", "ready"]);
    await expect(h.run("export-audit-log", "requester", {})).rejects.toSatisfy(isNotPermitted);
  });

  it("export-audit-log refuses past its limit of events, before recording anything", async () => {
    const recorded = () =>
      h.sql("system", (tx) =>
        rows(tx, sql`SELECT id FROM audit_events WHERE kind = 'audit_log.exported'`),
      );
    const before = (await recorded()).length;
    exportLimits.events = 1;
    try {
      await expect(h.run("export-audit-log", "admin", {})).rejects.toSatisfy(
        refusedWith("export-too-large"),
      );
    } finally {
      exportLimits.events = MAX_EXPORTED_EVENTS;
    }
    expect(await recorded()).toHaveLength(before);
  });
});
