import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError, type ServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { createHarness, failure, type Harness, hasDatabase } from "../testing/harness.ts";

interface Job {
  id: string;
  status: string;
  columns: { name: string; samples: string[]; attribute: string | null }[];
  attributes: { slug: string; not_importable: string | null }[];
  match_attribute: string | null;
  counts: { create: number; update: number; skip: number };
  rows: {
    row: number;
    outcome: string;
    record_id: string | null;
    cells: string[];
    problems: { column: number | null; message: string }[];
  }[];
  applied_by_actor_id: string | null;
  undo_until: string | null;
  kept: { records: number; values: number } | null;
}

// Wave 7, OR-7: a spreadsheet imported into an Object's Records as one job, planned, applied, and
// undone as one batch while its outside effects wait.
describe.skipIf(!hasDatabase())("importing records from a spreadsheet", () => {
  let h: Harness;
  let objectId: string;
  let acmeId: string;
  beforeAll(async () => {
    h = await createHarness();
    const vendor = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Vendor",
      plural_name: "Vendors",
      slug: "vendor",
    });
    objectId = vendor.id;
    const attribute = (input: Record<string, unknown>) =>
      h.run("create-attribute", "admin", { object_id: objectId, ...input });
    await attribute({ name: "Name", slug: "name", type: "text", is_required: true });
    await attribute({ name: "Code", slug: "code", type: "text", is_unique: true });
    await attribute({ name: "Spend", slug: "spend", type: "number" });
    await attribute({
      name: "Tier",
      slug: "tier",
      type: "select",
      config: {
        options: [
          { id: "gold", label: "Gold" },
          { id: "silver", label: "Silver" },
        ],
      },
    });
    await attribute({ name: "Active", slug: "active", type: "checkbox" });
    await attribute({ name: "Since", slug: "since", type: "date" });
    await attribute({ name: "Site", slug: "site", type: "location" });
    const acme = await h.run<{ id: string }>("create-record", "admin", {
      object_id: objectId,
      values: { name: "Acme", code: "A-1", spend: 10 },
    });
    acmeId = acme.id;
  });
  afterAll(async () => {
    await h.close();
  });

  const csv = [
    "Name,Code,Spend,Tier,Active,Since,Notes",
    'Acme Corp,A-1,"1,250",Gold,yes,10/21/2026,existing',
    "Beta,B-2,300,silver,no,2026-01-05,",
    "Gamma,B-2,7,Bronze,maybe,someday,",
    ",C-3,,,,,no name",
    ",,,,,,only a note",
  ].join("\n");
  const start = () =>
    h.run<Job>("create-import", "reviewer", {
      object_id: objectId,
      file_name: "vendors.csv",
      text: csv,
    });

  it("reads the file, matches columns by name, and plans each row with every reason it is skipped", async () => {
    const job = await start();
    expect(job.status).toBe("draft");
    expect(job.columns.map((c) => c.attribute)).toEqual([
      "name",
      "code",
      "spend",
      "tier",
      "active",
      "since",
      null,
    ]);
    expect(job.columns[0]?.samples).toEqual(["Acme Corp", "Beta", "Gamma"]);
    expect(job.attributes.find((a) => a.slug === "site")?.not_importable).toBe(
      "An address cannot be imported from a spreadsheet yet.",
    );
    expect(job.match_attribute).toBe("code");
    expect(job.counts).toEqual({ create: 1, update: 1, skip: 3 });
    const [acme, beta, gamma, nameless, empty] = job.rows;
    expect(acme).toMatchObject({ outcome: "update", record_id: acmeId });
    expect(beta).toMatchObject({ outcome: "create", record_id: null });
    expect(gamma?.problems).toEqual([
      { column: 3, message: "Tier has no option Bronze. Its options are Gold, Silver." },
      { column: 4, message: "Active must be yes or no." },
      { column: 5, message: "Since must be a date, such as 2026-10-21 or 10/21/2026." },
      { column: 1, message: "Row 3 has the same Code, and it must be unique." },
    ]);
    expect(nameless?.problems).toEqual([{ column: 0, message: "Name is required." }]);
    expect(empty?.problems).toEqual([
      { column: null, message: "This row has no value in a column being imported." },
    ]);
  });

  it("refuses a file it cannot read, and a mapping's every problem in one reply", async () => {
    const bad = await failure(
      h.run("create-import", "reviewer", {
        object_id: objectId,
        file_name: "x.csv",
        text: "Name\n",
      }),
    );
    expect(bad).toMatchObject({ code: "invalid" });
    expect((bad as ServiceError).details.issues).toEqual([
      { path: ["text"], message: "The file has a header row and no rows under it." },
    ]);
    const job = await start();
    const refused = await failure(
      h.run("map-import", "reviewer", {
        import_id: job.id,
        mapping: ["name", "name", "site", "nope", null, null, null],
      }),
    );
    expect((refused as ServiceError).details.issues).toEqual([
      { path: ["mapping", 1], message: "Column 1 already fills Name." },
      { path: ["mapping", 2], message: "An address cannot be imported from a spreadsheet yet." },
      { path: ["mapping", 3], message: "There is no attribute nope on this object." },
    ]);
    // Without the unique column, nothing is matched and every named row creates a record.
    const unmatched = await h.run<Job>("map-import", "reviewer", {
      import_id: job.id,
      mapping: ["name", null, "spend", null, null, null, null],
    });
    expect(unmatched.match_attribute).toBeNull();
    expect(unmatched.counts).toEqual({ create: 3, update: 0, skip: 2 });
  });

  it("applies the plan on channel import, holds its events, and settles them once no Undo can come", async () => {
    const job = await start();
    const applied = await h.run<Job>("apply-import", "reviewer", { import_id: job.id });
    expect(applied.status).toBe("applied");
    expect(applied.applied_by_actor_id).toBe(h.people.reviewer.id);
    expect(applied.counts).toEqual({ create: 1, update: 1, skip: 3 });
    const betaId = applied.rows[1]?.record_id as string;
    const values = await h.sql("system", (tx) =>
      rows<{ slug: string; value: unknown; channel: string }>(
        tx,
        sql`SELECT a.slug, v.value, v.channel FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id
             WHERE v.record_id = ${betaId} AND v.active_until IS NULL ORDER BY a.slug`,
      ),
    );
    expect(values).toEqual([
      { slug: "active", value: false, channel: "import" },
      { slug: "code", value: "B-2", channel: "import" },
      { slug: "name", value: "Beta", channel: "import" },
      { slug: "since", value: "2026-01-05", channel: "import" },
      { slug: "spend", value: 300, channel: "import" },
      { slug: "tier", value: { option_id: "silver" }, channel: "import" },
    ]);
    const events = () =>
      h.sql("system", (tx) =>
        rows<{ type: string; subject_id: string }>(
          tx,
          sql`SELECT type, subject_id FROM events WHERE subject_id = ANY(${uuidArray([betaId, acmeId])}) AND type LIKE 'record.%' ORDER BY type`,
        ),
      );
    const before = (await events()).length;
    await h.drain();
    expect((await events()).length).toBe(before);
    // A second apply, or a change of its mapping, is refused.
    expect(await failure(h.run("apply-import", "reviewer", { import_id: job.id }))).toMatchObject({
      details: { refusal: { code: "import-done" } },
    });
    h.clock.advance(10 * 60_000);
    await h.drain();
    expect((await events()).slice(before)).toEqual([
      { type: "record.created", subject_id: betaId },
      { type: "record.updated", subject_id: acmeId },
    ]);
    expect(await failure(h.run("undo-import", "reviewer", { import_id: job.id }))).toMatchObject({
      details: { refusal: { code: "undo-closed" } },
    });
    const read = await h.run<Job>("get-import", "approver", { import_id: job.id });
    expect(read.counts).toEqual({ create: 1, update: 1, skip: 3 });
  });

  it("undoes as one batch: archives what it created, puts back what it changed, and keeps what changed since", async () => {
    const text = ["Name,Code,Spend", "Delta,D-4,5", "Echo,E-5,6", "Acme,A-1,99"].join("\n");
    const job = await h.run<Job>("create-import", "reviewer", {
      object_id: objectId,
      file_name: "more.csv",
      text,
    });
    const applied = await h.run<Job>("apply-import", "reviewer", { import_id: job.id });
    const [delta, echo] = applied.rows.map((r) => r.record_id as string);
    // Someone changes Echo within the window: it is kept.
    await h.run("update-record", "admin", { record_id: echo, values: { spend: 7 } });
    const undone = await h.run<Job>("undo-import", "reviewer", { import_id: job.id });
    expect(undone.status).toBe("undone");
    expect(undone.kept).toEqual({ records: 1, values: 0 });
    const state = await h.sql("system", (tx) =>
      rows<{ id: string; archived: boolean }>(
        tx,
        sql`SELECT id, archived_at IS NOT NULL AS archived FROM records WHERE id = ANY(${uuidArray([delta as string, echo as string])}) ORDER BY id`,
      ),
    );
    expect(Object.fromEntries(state.map((r) => [r.id, r.archived]))).toEqual({
      [delta as string]: true,
      [echo as string]: false,
    });
    // An archived record leaves its object's list.
    const listed = await h.run<{ items: { id: string }[] }>("list-records", "admin", {
      object_id: objectId,
      limit: 100,
    });
    expect(listed.items.map((r) => r.id)).not.toContain(delta);
    expect(listed.items.map((r) => r.id)).toContain(echo);
    const acme = await h.run<{ items: { values: Record<string, unknown> }[] }>(
      "get-records-by-ids",
      "admin",
      { ids: [acmeId] },
    );
    expect(acme.items[0]?.values.spend).toBe(1250);
    // Undone in time, it sent nothing.
    h.clock.advance(10 * 60_000);
    await h.drain();
    const sent = await h.sql("system", (tx) =>
      rows(tx, sql`SELECT 1 FROM events WHERE subject_id = ${delta}`),
    );
    expect(sent).toEqual([]);
    const again = await failure(h.run("undo-import", "reviewer", { import_id: job.id }));
    expect(isServiceError(again, "refused")).toBe(true);
  });

  it("refuses an import with nothing to write, and a reader without write", async () => {
    const job = await h.run<Job>("create-import", "reviewer", {
      object_id: objectId,
      file_name: "none.csv",
      text: "Notes\nhello",
    });
    expect(await failure(h.run("apply-import", "reviewer", { import_id: job.id }))).toMatchObject({
      details: { refusal: { code: "import-empty" } },
    });
    expect(
      await failure(
        h.run("create-import", "reviewer", {
          object_id: h.organization.partyObjectId,
          file_name: "parties.csv",
          text: "Name\nAda",
        }),
      ),
    ).toMatchObject({ code: "not_permitted" });
  });
});
