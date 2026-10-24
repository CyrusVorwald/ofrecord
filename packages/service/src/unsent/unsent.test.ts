import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBundle } from "../audit-package/bundle.ts";
import { rows } from "../session/index.ts";
import {
  asOwner,
  createHarness,
  type Harness,
  hasDatabase,
  isNotFound,
} from "../testing/harness.ts";

type Unsent = { place: string; body: string; updated_at: string | null };

/**
 * Unsent words on the server (wave 4; docs/api-surface.md, Collaboration): the writer's own alone,
 * kept per place, cleared by a blank body, outside the record, and purged 30 days after they last
 * changed.
 */
describe.skipIf(!hasDatabase())("unsent words", () => {
  let h: Harness;
  let caseId: string;
  let processId: string;
  beforeAll(async () => {
    h = await createHarness();
    processId = (await h.installPurchaseRequest()).processId;
    caseId = (await h.submittedPurchase()).id;
  });
  afterAll(async () => {
    await h?.close();
  });

  const list = async (person: "reviewer" | "requester" | "admin") =>
    (await h.run<{ items: Unsent[] }>("list-unsent-texts", person, { case_id: caseId })).items;
  const save = (person: "reviewer" | "requester" | "admin", place: string, body: string) =>
    h.run<Unsent>("save-unsent-text", person, { case_id: caseId, place, body });

  it("keeps each place's words for their writer, replaced as they type, and clears them when blank", async () => {
    const reason = await save("reviewer", "reason:budget", "The quote is");
    expect(reason).toMatchObject({ place: "reason:budget", body: "The quote is" });
    await save("reviewer", "reason:budget", "The quote is from last year.");
    await save("reviewer", "comment", "Can you ask for a newer quote?");
    expect((await list("reviewer")).map((u) => [u.place, u.body])).toEqual([
      ["comment", "Can you ask for a newer quote?"],
      ["reason:budget", "The quote is from last year."],
    ]);
    expect(await save("reviewer", "comment", "  ")).toMatchObject({ body: "", updated_at: null });
    expect((await list("reviewer")).map((u) => u.place)).toEqual(["reason:budget"]);
  });

  it("ignores a save older than the change kept, so a late save never brings back sent words", async () => {
    const at = (ms: number) => new Date(Date.UTC(2026, 9, 12, 9, 0, 0, ms)).toISOString();
    const timed = (place: string, body: string, ms: number) =>
      h.run<Unsent>("save-unsent-text", "reviewer", {
        case_id: caseId,
        place,
        body,
        client_at: at(ms),
      });
    // Typed, then sent: the clear (1050 ms) lands before the save it overtook (1000 ms).
    await timed("reply:01a12d86-0000-7000-8000-0000000000e1", "Looks right to me", 0);
    await timed("reply:01a12d86-0000-7000-8000-0000000000e1", "", 1050);
    const late = await timed(
      "reply:01a12d86-0000-7000-8000-0000000000e1",
      "Looks right to me, thanks",
      1000,
    );
    expect(late).toMatchObject({ body: "", updated_at: null });
    expect((await list("reviewer")).map((u) => u.place)).not.toContain(
      "reply:01a12d86-0000-7000-8000-0000000000e1",
    );
    // Typing again after the send is newer, and kept.
    expect(
      await timed("reply:01a12d86-0000-7000-8000-0000000000e1", "One more thing", 2000),
    ).toMatchObject({ body: "One more thing" });
    // An older save behind a kept one answers with the newer words.
    expect(
      await timed("reply:01a12d86-0000-7000-8000-0000000000e1", "One more", 1500),
    ).toMatchObject({ body: "One more thing" });
  });

  it("shows them to no one else, the System Actor included", async () => {
    await save("reviewer", "asks:budget", "A quote from this year");
    expect(await list("requester")).toEqual([]);
    expect(await list("admin")).toEqual([]);
    const seen = await h.sql("system", (tx) =>
      rows(tx, sql`SELECT id FROM unsent_texts WHERE case_id = ${caseId}`),
    );
    expect(seen).toEqual([]);
  });

  it("refuses a case the caller cannot read, and a place that is not one", async () => {
    const other = await h.startPurchase({ amount: "100", by: "admin" });
    await expect(
      h.run("save-unsent-text", "requester", {
        case_id: other.case.id,
        place: "comment",
        body: "Hello",
      }),
    ).rejects.toSatisfy(isNotFound);
    await expect(save("reviewer", "anything", "Hello")).rejects.toThrow();
    await expect(
      h.run("save-unsent-text", "reviewer", { place: "comment", body: "Hello" }),
    ).rejects.toMatchObject({
      details: {
        issues: [
          expect.objectContaining({
            message: "Name one case, record, process, form, policy, or object.",
          }),
        ],
      },
    });
  });

  it("keeps an intake form's values on its process for their writer, until a case starts from it", async () => {
    const intake = (person: "requester" | "reviewer", body: string) =>
      h.run<Unsent>("save-unsent-text", person, { process_id: processId, place: "intake", body });
    const listed = async (person: "requester" | "reviewer") =>
      (await h.run<{ items: Unsent[] }>("list-unsent-texts", person, { process_id: processId }))
        .items;
    const values = JSON.stringify({ vendor: "Northwind", reason: "Laptops" });
    expect(await intake("requester", values)).toMatchObject({
      process_id: processId,
      place: "intake",
      body: values,
    });
    expect((await listed("requester")).map((u) => u.body)).toEqual([values]);
    // The writer's alone.
    expect(await listed("reviewer")).toEqual([]);
    // A process's one place is its intake form, and an intake form is a process's.
    await expect(
      h.run("save-unsent-text", "requester", {
        process_id: processId,
        place: "comment",
        body: "x",
      }),
    ).rejects.toThrow();
    await expect(
      h.run("save-unsent-text", "requester", { case_id: caseId, place: "intake", body: "x" }),
    ).rejects.toThrow();
    // Starting a case spends it, as a sent comment's words are.
    await h.startPurchase({ amount: "120" });
    expect(await listed("requester")).toEqual([]);
  });

  it("keeps New record's values on an object for their writer, until they make a record of it (review S4)", async () => {
    const party = h.organization.partyObjectId;
    const keep = (person: "admin" | "reviewer", body: string) =>
      h.run<Unsent>("save-unsent-text", person, { object_id: party, place: "new", body });
    const listed = async (person: "admin" | "reviewer") =>
      (await h.run<{ items: Unsent[] }>("list-unsent-texts", person, { object_id: party })).items;
    const values = JSON.stringify({ tab: "t", values: { name: "Kept party" } });
    expect(await keep("admin", values)).toMatchObject({
      object_id: party,
      place: "new",
      body: values,
    });
    expect((await listed("admin")).map((u) => u.body)).toEqual([values]);
    // The writer's alone.
    expect(await listed("reviewer")).toEqual([]);
    // An object's one place is its new record, and a new record is an object's.
    await expect(
      h.run("save-unsent-text", "admin", { object_id: party, place: "comment", body: "x" }),
    ).rejects.toThrow();
    await expect(
      h.run("save-unsent-text", "admin", { process_id: processId, place: "new", body: "x" }),
    ).rejects.toThrow();
    // Making a record spends it, as starting a case spends an intake form's.
    await h.run("create-record", "admin", { object_id: party, values: { name: "Kept party" } });
    expect(await listed("admin")).toEqual([]);
  });

  it("refuses a process the caller cannot read", async () => {
    await expect(
      h.run("list-unsent-texts", "requester", {
        process_id: "01a12d86-0000-7000-8000-0000000000ff",
      }),
    ).rejects.toSatisfy(isNotFound);
  });

  it("keeps them out of the case's history, its events, and its Audit package", async () => {
    const secret = "Sentinel unsent 7f3a";
    await save("reviewer", "reason:legal", secret);
    const history = await h.run<{ items: unknown[] }>("get-case-history", "admin", {
      project_id: h.organization.projectId,
      case_id: caseId,
    });
    expect(JSON.stringify(history)).not.toContain(secret);
    const events = await h.sql("system", (tx) =>
      rows<{ payload: unknown }>(tx, sql`SELECT payload FROM events WHERE case_id = ${caseId}`),
    );
    expect(JSON.stringify(events)).not.toContain(secret);
    const bundle = await h.sql("admin", (tx) =>
      buildBundle(tx, { caseId, projectId: h.organization.projectId, asOf: h.clock.now() }),
    );
    expect(JSON.stringify(bundle)).not.toContain(secret);
  });

  it("is purged by the worker 30 days after it last changed, and not before", async () => {
    await save("requester", "comment", "Old words");
    await save("requester", "reply:01a12d86-0000-7000-8000-000000000001", "Fresh words");
    await asOwner(
      h,
      ["unsent_texts", "cases"],
      // Past the trigger that stamps each change with now.
      sql.raw(
        "ALTER TABLE unsent_texts DISABLE TRIGGER unsent_texts_set_updated_at; UPDATE unsent_texts SET updated_at = now() - interval '31 days' WHERE body = 'Old words'; ALTER TABLE unsent_texts ENABLE TRIGGER unsent_texts_set_updated_at",
      ),
    );
    const report = await h.worker.maintenance();
    expect(report?.unsent).toBeGreaterThanOrEqual(1);
    expect((await list("requester")).map((u) => u.body)).toEqual(["Fresh words"]);
  });
});
