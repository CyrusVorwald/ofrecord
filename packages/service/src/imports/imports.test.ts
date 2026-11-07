import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError, type ServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import {
  asOwner,
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  type Person,
} from "../testing/harness.ts";
import { statementsOf } from "../testing/statements.ts";
import { countsMoved } from "./apply.ts";

interface Job {
  plan_version: number;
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
    left_empty: { column: number; message: string }[];
  }[];
  values: {
    column: number;
    raw: string;
    rows: number;
    reads_as: string | null;
    problem: string | null;
    override: unknown;
  }[];
  applied_by_actor_id: string | null;
  undo_until: string | null;
  kept: {
    records: number;
    values: number;
    problems: { record_id: string; attribute: string; message: string }[];
  } | null;
}

// Wave 7, OR-7: a spreadsheet imported into an Object's Records as one job: planned, its values
// reviewed in place, applied as create-record and update-record write, and undone for a day as one
// compensating change.
describe("what moved since an import's preview", () => {
  it("lists each count that moved, joined as a list", () => {
    expect(
      countsMoved({ create: 1, update: 1, skip: 1 }, { create: 2, update: 0, skip: 1_200 }),
    ).toBe(
      "2 rows now create a record (1 before), 0 rows now update one (1 before), and 1,200 rows now are skipped (1 before)",
    );
    expect(countsMoved({ create: 1, update: 1, skip: 0 }, { create: 2, update: 0, skip: 0 })).toBe(
      "2 rows now create a record (1 before) and 0 rows now update one (1 before)",
    );
  });
});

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
    await attribute({ name: "Tax id", slug: "tax", type: "text", is_unique: true });
    const acme = await h.run<{ id: string }>("create-record", "admin", {
      object_id: objectId,
      values: { name: "Acme", code: "A-1", spend: 10, tax: "T-1" },
    });
    acmeId = acme.id;
  });
  afterAll(async () => {
    await h?.close();
  });

  const csv = [
    "Name,Code,Spend,Tier,Active,Since,Notes",
    'Acme Corp,A-1,"1,250",Gold,yes,10/21/2026,existing',
    "Beta,B-2,300,silver,no,2026-01-05,",
    "Gamma,B-2,7,Bronze,maybe,someday,",
    "",
    ",C-3,,,,,no name",
    ",,,,,,only a note",
  ].join("\n");
  const start = (text = csv, person: "reviewer" | "requester" | "admin" = "reviewer") =>
    h.run<Job>("create-import", person, { object_id: objectId, file_name: "vendors.csv", text });
  const events = (ids: string[]) =>
    h.sql("system", (tx) =>
      rows<{ type: string; subject_id: string }>(
        tx,
        sql`SELECT type, subject_id FROM events WHERE subject_id = ANY(${uuidArray(ids)}) AND type LIKE 'record.%' ORDER BY sequence`,
      ),
    );
  /** Applies as the preview counted, then moves the clock on, so what follows is after it. */
  /** The statuses of `import.changed` about an import that a person reads, in order (A-5). */
  const told = (person: Person, importId: string) =>
    h
      .sql(person, (tx) =>
        rows<{ status: string }>(
          tx,
          sql`SELECT payload->>'status' AS status FROM events
               WHERE type = 'import.changed' AND subject_id = ${importId} ORDER BY sequence`,
        ),
      )
      .then((found) => found.map((e) => e.status));
  const apply = async (job: Job, person: "reviewer" | "requester" | "admin" = "reviewer") => {
    const applied = await h.run<Job>("apply-import", person, {
      import_id: job.id,
      expected: job.counts,
      plan_version: job.plan_version,
    });
    h.clock.advance(1000);
    return applied;
  };

  it("reads the file, matches columns by name, numbers rows as the spreadsheet does, and gives every reason a row is skipped", async () => {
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
    // An address is filled a part a column (records-lists 6.6).
    expect(job.attributes.find((a) => a.slug === "site")).toMatchObject({
      not_importable: "Choose a part of Site, such as City.",
      parts: expect.arrayContaining([{ key: "site.city", name: "City" }]),
    });
    expect(job.match_attribute).toBe("code");
    expect(job.counts).toEqual({ create: 1, update: 1, skip: 3, left_empty: 0 });
    const [acme, beta, gamma, nameless, empty] = job.rows;
    expect(acme).toMatchObject({ row: 2, outcome: "update", record_id: acmeId });
    expect(beta).toMatchObject({ row: 3, outcome: "create", record_id: null });
    // An option the optional Tier does not have never skips a row; the bad yes or no and date do.
    expect(gamma?.problems).toEqual([
      { column: 4, message: "Active must be yes or no." },
      { column: 5, message: "Since must be a date, such as 2026-10-21 or 10/21/2026." },
      { column: 1, message: "Row 3 has the same Code, and it must be unique." },
    ]);
    // The blank row 5 is counted, as the spreadsheet counts it.
    expect(nameless).toMatchObject({
      row: 6,
      problems: [{ column: 0, message: "Name is required." }],
    });
    expect(empty).toMatchObject({
      row: 7,
      problems: [{ column: null, message: "This row has no value in a column being imported." }],
    });
    // The review lists what a lookup reads and what cannot be read, the unreadable first.
    const tier = job.values.filter((v) => v.column === 3);
    expect(tier.map((v) => [v.raw, v.reads_as, v.problem])).toEqual([
      ["Bronze", null, "Tier has no option Bronze. Its options are Gold, Silver."],
      ["Gold", "Gold", null],
      ["silver", "Silver", null],
    ]);
  });

  it("imports a row whose optional value it cannot read, that value left empty and said (clarity critique, lists)", async () => {
    const job = await start(
      [
        "Name,Code,Tier,Active",
        "Party C,C-9,Org,yes",
        "Party D,D-9,Individual,no",
        ",E-9,Gold,yes",
      ].join("\n"),
    );
    expect(job.counts).toEqual({ create: 2, update: 0, skip: 1, left_empty: 2 });
    const [c, d, nameless] = job.rows;
    expect(c).toMatchObject({
      outcome: "create",
      problems: [],
      left_empty: [{ column: 2, message: "Tier has no option Org. Its options are Gold, Silver." }],
    });
    expect(d?.left_empty).toEqual([
      { column: 2, message: "Tier has no option Individual. Its options are Gold, Silver." },
    ]);
    // A required value still skips its row, as before.
    expect(nameless).toMatchObject({
      outcome: "skip",
      problems: [{ column: 0, message: "Name is required." }],
      left_empty: [],
    });
    const applied = await apply(job);
    const made = applied.rows.find((r) => r.row === 2)?.record_id as string;
    const read = await h.run<{ items: { facts: { slug: string; text: string | null }[] }[] }>(
      "get-records-by-ids",
      "reviewer",
      { ids: [made] },
    );
    const facts = new Map(read.items[0]?.facts.map((f) => [f.slug, f.text]));
    expect([facts.get("name"), facts.get("code"), facts.get("tier") ?? null]).toEqual([
      "Party C",
      "C-9",
      null,
    ]);
    expect(applied.rows.find((r) => r.row === 2)?.left_empty).toEqual(c?.left_empty);
  });

  it("counts and lists a value left empty past the rows the plan shows first (clarity review, major 3)", async () => {
    const lines = Array.from({ length: 30 }, (_, i) => `Party ${i},P-${i},Gold,yes`);
    lines[25] = "Party 25,P-25,Org,yes";
    const job = await start(["Name,Code,Tier,Active", ...lines].join("\n"));
    expect(job.counts).toEqual({ create: 30, update: 0, skip: 0, left_empty: 1 });
    // The file's 27th line, the 26th row, past the 20 the plan lists first.
    expect(job.rows.map((r) => r.row).slice(20)).toEqual([27]);
    expect(job.rows.at(-1)?.left_empty).toEqual([
      { column: 2, message: "Tier has no option Org. Its options are Gold, Silver." },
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
      { path: ["mapping", 2], message: "Choose a part of Site, such as City." },
      { path: ["mapping", 3], message: "There is no attribute nope on this object." },
    ]);
    const unmatched = await h.run<Job>("map-import", "reviewer", {
      import_id: job.id,
      mapping: ["name", null, "spend", null, null, null, null],
    });
    expect(unmatched.match_attribute).toBeNull();
    expect(unmatched.counts).toEqual({ create: 3, update: 0, skip: 2, left_empty: 0 });
  });

  it("imports a value as the review chooses for every row holding it, checked as create-record checks it", async () => {
    const job = await start();
    const bronze = { import_id: job.id, column: 3, raw: "Bronze" };
    const wrong = await failure(
      h.run("review-import", "reviewer", { ...bronze, value: { option_id: "platinum" } }),
    );
    expect((wrong as ServiceError).details.issues).toEqual([
      { path: ["value"], message: "Tier must be one of its options." },
    ]);
    const chosen = await h.run<Job>("review-import", "reviewer", {
      ...bronze,
      value: { option_id: "silver" },
    });
    expect(chosen.values.find((v) => v.raw === "Bronze")?.override).toEqual({
      value: { option_id: "silver" },
    });
    expect(chosen.rows[2]?.problems.map((p) => p.column)).toEqual([4, 5, 1]);
    // A skipped value imports as blank.
    const skipped = await h.run<Job>("review-import", "reviewer", {
      import_id: job.id,
      column: 4,
      raw: "maybe",
      skip: true,
    });
    expect(skipped.rows[2]?.problems.map((p) => p.column)).toEqual([5, 1]);
    const cleared = await h.run<Job>("review-import", "reviewer", bronze);
    expect(cleared.values.find((v) => v.raw === "Bronze")?.override).toBeNull();
  });

  it("refuses an apply whose plan moved since the preview, naming what moved", async () => {
    const job = await start("Name,Code\nAcme,A-1\nNew,N-1");
    expect(job.counts).toEqual({ create: 1, update: 1, skip: 0, left_empty: 0 });
    await h.run("update-record", "admin", { record_id: acmeId, values: { code: "A-9" } });
    const moved = await failure(apply(job));
    expect(moved).toMatchObject({ code: "conflict" });
    expect(moved?.message).toBe(
      "The records changed since the preview: 2 rows now create a record (1 before) and 0 rows now update one (1 before). Look over the plan and import again.",
    );
    await h.run("update-record", "admin", { record_id: acmeId, values: { code: "A-1" } });
  });

  it("applies the plan on channel import, sending its events at once and evaluating its cases", async () => {
    const job = await start();
    const applied = await apply(job);
    expect(applied.status).toBe("applied");
    expect(applied.applied_by_actor_id).toBe(h.people.reviewer.id);
    expect(new Date(applied.undo_until as string).getTime()).toBe(
      h.clock.now().getTime() - 1000 + 24 * 60 * 60_000,
    );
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
    expect(await events([betaId, acmeId])).toEqual(
      expect.arrayContaining([
        { type: "record.created", subject_id: betaId },
        { type: "record.updated", subject_id: acmeId },
      ]),
    );
    // Applied, the import takes no second apply, review, or restore.
    const done = { details: { refusal: { code: "import-done" } } };
    expect(await failure(apply(job))).toMatchObject(done);
    expect(
      await failure(
        h.run("review-import", "reviewer", { import_id: job.id, column: 3, raw: "Bronze" }),
      ),
    ).toMatchObject(done);
    expect(await failure(h.run("restore-import", "reviewer", { import_id: job.id }))).toMatchObject(
      done,
    );
    const read = await h.run<Job>("get-import", "admin", { import_id: job.id });
    expect(read.counts).toEqual({ create: 1, update: 1, skip: 3, left_empty: 0 });
  });

  it("undoes as one compensating change: archives what it made, puts back what it changed, keeps what changed or was cleared since, and names what cannot go back", async () => {
    const text = ["Name,Code,Spend,Tax id", "Delta,D-4,5,", "Echo,E-5,6,", "Acme,A-1,99,T-2"].join(
      "\n",
    );
    const job = await start(text);
    const applied = await apply(job);
    const [delta, echo] = applied.rows.map((r) => r.record_id as string) as [string, string];
    // In the window: Echo is changed, Acme's spend is cleared, and another record takes T-1.
    await h.run("update-record", "admin", { record_id: echo, values: { spend: 7 } });
    await h.run("update-record", "admin", { record_id: acmeId, values: { spend: null } });
    await h.run("create-record", "admin", {
      object_id: objectId,
      values: { name: "Holder", code: "H-1", tax: "T-1" },
    });
    const undone = await h.run<Job>("undo-import", "reviewer", { import_id: job.id });
    expect(undone.status).toBe("undone");
    expect(undone.kept).toEqual({
      records: 1,
      values: 2,
      problems: [
        { record_id: acmeId, attribute: "Tax id", message: "Another record has this Tax id." },
      ],
    });
    const archived = await h.sql("system", (tx) =>
      rows<{ id: string; archived: boolean }>(
        tx,
        sql`SELECT id, archived_at IS NOT NULL AS archived FROM records WHERE id = ANY(${uuidArray([delta, echo])})`,
      ),
    );
    expect(Object.fromEntries(archived.map((r) => [r.id, r.archived]))).toEqual({
      [delta]: true,
      [echo]: false,
    });
    expect((await events([delta])).map((e) => e.type)).toEqual([
      "record.created",
      "record.archived",
    ]);
    const acme = await h.run<{ items: { values: Record<string, unknown> }[] }>(
      "get-records-by-ids",
      "admin",
      { ids: [acmeId] },
    );
    // The cleared spend stays cleared; the tax id another record took stays the import's.
    expect(acme.items[0]?.values).toMatchObject({ tax: "T-2" });
    expect(acme.items[0]?.values.spend ?? null).toBeNull();
    const listed = await h.run<{ items: { id: string }[] }>("list-records", "admin", {
      object_id: objectId,
      limit: 100,
    });
    expect(listed.items.map((r) => r.id)).not.toContain(delta);
    expect(await failure(h.run("undo-import", "reviewer", { import_id: job.id }))).toMatchObject({
      details: { refusal: { code: "import-done" } },
    });
    // Its apply's end and its Undo's are told to whoever reads the import (A-5): its importer, who
    // pressed both, and the approver, who pressed neither but may import and read every record;
    // not the requester, who does not read it.
    expect(await told("reviewer", job.id)).toEqual(["draft", "applied", "undone"]);
    expect(await told("approver", job.id)).toEqual(["draft", "applied", "undone"]);
    expect(await told("requester", job.id)).toEqual([]);
  });

  it("puts back a value the import changed, with its event", async () => {
    const job = await start("Name,Code,Spend\nAcme,A-1,42");
    await apply(job);
    await h.run("update-record", "admin", { record_id: acmeId, values: { spend: 10 } });
    const before = (await events([acmeId])).length;
    const again = await start("Name,Code,Spend\nAcme,A-1,43");
    await apply(again);
    await h.run<Job>("undo-import", "reviewer", { import_id: again.id });
    const acme = await h.run<{ items: { values: Record<string, unknown> }[] }>(
      "get-records-by-ids",
      "admin",
      { ids: [acmeId] },
    );
    expect(acme.items[0]?.values.spend).toBe(10);
    expect((await events([acmeId])).slice(before).map((e) => e.type)).toEqual([
      "record.updated",
      "record.updated",
    ]);
  });

  it("keeps, on a requester's Undo, a record something they cannot see now names", async () => {
    await h.run("create-attribute", "admin", {
      object_id: objectId,
      name: "Parent",
      slug: "parent",
      type: "record_reference",
      config: { object_id: objectId },
    });
    const job = await start("Name,Code\nChild Co,K-1", "requester");
    const applied = await apply(job, "requester");
    const child = applied.rows[0]?.record_id as string;
    await h.run("create-record", "reviewer", {
      object_id: objectId,
      values: { name: "Contract", code: "K-2", parent: { record_id: child } },
    });
    const undone = await h.run<Job>("undo-import", "requester", { import_id: job.id });
    expect(undone.kept?.records).toBe(1);
  });

  it("keeps a cell's known options and leaves out only one it has not, saying what it sets (clarity review, minor 12)", async () => {
    await h.run("create-attribute", "admin", {
      object_id: objectId,
      name: "Labels",
      slug: "labels",
      type: "multi_select",
      is_multi_value: true,
      config: {
        options: [
          { id: "red", label: "Red" },
          { id: "blue", label: "Blue" },
          { id: "green", label: "Green" },
        ],
      },
    });
    const painted = await h.run<{ id: string }>("create-record", "admin", {
      object_id: objectId,
      values: { name: "Painted", code: "P-0", labels: [{ option_id: "green" }] },
    });
    const job = await start("Name,Code,Labels\nPainted,P-0,Red;Teal;Blue\nFresh,P-1,Blue;Mauve");
    expect(job.counts).toMatchObject({ create: 1, update: 1, skip: 0, left_empty: 2 });
    expect(job.rows.map((r) => [r.row, r.left_empty])).toEqual([
      [
        2,
        [
          {
            column: 2,
            message:
              "Labels is set to Red, Blue: it has no option Teal. Its options are Red, Blue, Green.",
          },
        ],
      ],
      [
        3,
        [
          {
            column: 2,
            message:
              "Labels is set to Blue: it has no option Mauve. Its options are Red, Blue, Green.",
          },
        ],
      ],
    ]);
    await apply(job);
    const read = await h.run<{ items: { values: Record<string, unknown> }[] }>(
      "get-records-by-ids",
      "admin",
      { ids: [painted.id] },
    );
    expect(read.items[0]?.values.labels).toEqual([{ option_id: "red" }, { option_id: "blue" }]);
  });

  it("skips a value a record the importer cannot read holds, as already in use, and never names it", async () => {
    const job = await start("Name,Code\nSecret twin,A-1\nFresh,F-1", "requester");
    expect(job.counts).toEqual({ create: 1, update: 0, skip: 1, left_empty: 0 });
    expect(job.rows[0]?.problems).toEqual([{ column: 1, message: "This Code is already in use." }]);
    const applied = await apply(job, "requester");
    expect(applied.counts).toEqual({ create: 1, update: 0, skip: 1, left_empty: 0 });
  });

  it("shows an import only to its importer and to who may import and read every record", async () => {
    const job = await start("Name,Code\nPrivate,P-1\n", "admin");
    expect(await failure(h.run("get-import", "requester", { import_id: job.id }))).toMatchObject({
      code: "not_found",
    });
    expect((await h.run<Job>("get-import", "reviewer", { import_id: job.id })).id).toBe(job.id);
  });

  // Review of web-5b2: the imports list reads again on import.changed and has no timer, so a draft
  // started, set aside or brought back is told to whoever reads it, not only an apply or an Undo.
  it("tells whoever reads an import that a draft was started, discarded and restored", async () => {
    const job = await start("Name,Code\nMike,M-1", "reviewer");
    await h.run("discard-import", "reviewer", { import_id: job.id });
    await h.run("restore-import", "reviewer", { import_id: job.id });
    expect(await told("reviewer", job.id)).toEqual(["draft", "draft", "draft"]);
    expect(await told("approver", job.id)).toEqual(["draft", "draft", "draft"]);
    expect(await told("requester", job.id)).toEqual([]);
  });

  // Owner, 31 October (final review C13, C14): a draft is mapped and reviewed by its importer
  // alone; an applied import is undone by its importer or an administrator of its Project.
  it("lets only its importer map and review it, and its importer or an administrator undo it", async () => {
    // The admin's import, which the reviewer reads, since they may import and read every record.
    const job = await start("Name,Code,Tier\nKilo,K-9,Gold", "admin");
    const tier = job.values.find((v) => v.raw === "Gold") as Job["values"][number];
    expect(
      await failure(
        h.run("map-import", "reviewer", {
          import_id: job.id,
          mapping: job.columns.map((c) => c.attribute),
        }),
      ),
    ).toMatchObject({ code: "not_permitted" });
    expect(
      await failure(
        h.run("review-import", "reviewer", {
          import_id: job.id,
          column: tier.column,
          raw: tier.raw,
          skip: true,
        }),
      ),
    ).toMatchObject({ code: "not_permitted" });
    await apply(job, "admin");
    expect(await failure(h.run("undo-import", "reviewer", { import_id: job.id }))).toMatchObject({
      code: "not_permitted",
    });
    // The reviewer's own, which the Project's administrator undoes for them.
    const theirs = await apply(await start("Name,Code\nKite,K-8", "reviewer"), "reviewer");
    expect((await h.run<Job>("undo-import", "admin", { import_id: theirs.id })).status).toBe(
      "undone",
    );
    // Its importer and the administrator who undid it each read both ends (A-5).
    expect(await told("reviewer", theirs.id)).toEqual(["draft", "applied", "undone"]);
    expect(await told("admin", theirs.id)).toEqual(["draft", "applied", "undone"]);
  });

  // Decided with the leaders (eow-c C15): a record the import made that someone commented on holds
  // their words, so it is kept, as one someone changed is.
  it("keeps a record it made that someone commented on", async () => {
    const job = await start("Name,Code\nLima,L-9", "reviewer");
    const applied = await apply(job, "reviewer");
    const lima = applied.rows[0]?.record_id as string;
    await h.run("create-comment", "admin", { record_id: lima, body: "Checked their tax id." });
    const undone = await h.run<Job>("undo-import", "reviewer", { import_id: job.id });
    expect(undone.kept?.records).toBe(1);
  });

  // End-of-wave list, records-lists part 5 re-check R2-N1 (eow-c C12): a clear writes no value row,
  // so the conflict names whoever cleared, from the record's history.
  it("names the colleague who cleared a value when an Undo would replace their change", async () => {
    const job = await start("Name,Code,Spend\nMike,M-9,40", "reviewer");
    const applied = await apply(job, "reviewer");
    const mike = applied.rows[0]?.record_id as string;
    await h.run("update-record", "admin", { record_id: mike, values: { spend: null } });
    const refused = await failure(
      h.run("update-record", "reviewer", {
        record_id: mike,
        values: { spend: 41 },
        expected: { spend: 40 },
      }),
    );
    expect(refused).toMatchObject({ code: "conflict" });
    expect((refused as ServiceError).message).toBe(
      `${h.people.admin.displayName} changed Spend since. This would replace their change.`,
    );
  });

  // eow-c review 9 (final review C10, owner 30 October): an Undo judges and writes set-based, so
  // putting back the values of 12 records takes the statements putting back 2 take.
  it("undoes 12 records in as many statements as 2", async () => {
    const undoStatements = async (n: number, tag: string) => {
      // Tax id is unique, so each value put back is judged against every other record's.
      const line = (i: number, tax: string) => `${tag}${i},${tag}-${i},${tax}-${tag}-${i}`;
      const file = (tax: string) =>
        ["Name,Code,Tax id", ...Array.from({ length: n }, (_, i) => line(i, tax))].join("\n");
      const made = await apply(await start(file("T"), "admin"), "admin");
      const changed = await apply(await start(file("U"), "admin"), "admin");
      expect(changed.counts.update).toBe(n);
      expect(made.counts.create).toBe(n);
      return statementsOf(h, async () => {
        await h.run("undo-import", "admin", { import_id: changed.id, confirm: true });
      });
    };
    const two = await undoStatements(2, "Pair");
    const twelve = await undoStatements(12, "Dozen");
    expect(twelve).toBe(two);
  });

  it("refuses an Undo once its day has passed", async () => {
    const job = await start("Name,Code\nLate,L-1");
    await apply(job);
    h.clock.advance(24 * 60 * 60_000);
    expect(await failure(h.run("undo-import", "reviewer", { import_id: job.id }))).toMatchObject({
      details: { refusal: { code: "undo-closed" } },
    });
  });

  it("refuses an import with nothing to write, and a reader without write", async () => {
    const job = await h.run<Job>("create-import", "reviewer", {
      object_id: objectId,
      file_name: "none.csv",
      text: "Notes\nhello",
    });
    expect(await failure(apply(job))).toMatchObject({
      details: { refusal: { code: "import-empty" } },
    });
    expect(
      await failure(
        h.run("create-import", "requester", {
          object_id: h.organization.partyObjectId,
          file_name: "parties.csv",
          text: "Name\nAda",
        }),
      ),
    ).toMatchObject({ code: "not_permitted" });
  });

  it("lets only an import's Undo archive a record, once", async () => {
    const tried = await h
      .sql("admin", (tx) =>
        tx.execute(sql`UPDATE records SET archived_at = now() WHERE id = ${acmeId}`),
      )
      .catch((error: unknown) => error);
    expect(String((tried as Error).cause ?? tried)).toContain(
      "Only an import's Undo archives a record",
    );
  });

  it("empties an applied import's copy of its file once its Undo is over, and deletes an abandoned draft", async () => {
    const applied = await apply(await start("Name,Code\nOld,O-1"));
    const draft = await start("Name\nNever");
    await asOwner(
      h,
      ["import_jobs"],
      sql.raw(
        `ALTER TABLE import_jobs DISABLE TRIGGER import_jobs_set_updated_at;
         UPDATE import_jobs SET undo_until = now() - interval '1 minute' WHERE id = '${applied.id}';
         UPDATE import_jobs SET updated_at = now() - interval '31 days' WHERE id = '${draft.id}';
         ALTER TABLE import_jobs ENABLE TRIGGER import_jobs_set_updated_at;`,
      ),
    );
    expect((await h.worker.maintenance())?.imports).toBeGreaterThanOrEqual(2);
    const read = await h.run<Job>("get-import", "reviewer", { import_id: applied.id });
    expect(read.rows[0]).toMatchObject({ outcome: "create", cells: [] });
    const gone = await failure(h.run("get-import", "reviewer", { import_id: draft.id }));
    expect(isServiceError(gone, "not_found")).toBe(true);
  });

  it("keeps the value an import wrote when the one its Undo would put back is no email address, saying why (quality api R-1)", async () => {
    const email = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: objectId,
      name: "Email",
      slug: "email",
      type: "email",
    });
    const kept = await h.run<{ id: string }>("create-record", "admin", {
      object_id: objectId,
      values: { name: "Mailed Co", code: "M-1", email: "old@example.org" },
    });
    // A value today's check refuses, which no write stores: staged as the table's owner.
    await asOwner(
      h,
      ["attribute_values"],
      sql.raw(
        `ALTER TABLE attribute_values DISABLE TRIGGER USER;
         UPDATE attribute_values SET value = '"not an address"'::jsonb
          WHERE record_id = '${kept.id}' AND attribute_id = '${email.id}' AND active_until IS NULL;
         ALTER TABLE attribute_values ENABLE TRIGGER USER;`,
      ),
    );
    const job = await start("Name,Code,Email\nMailed Co,M-1,new@example.org");
    expect(job.counts).toMatchObject({ create: 0, update: 1 });
    await apply(job);
    const undone = await h.run<Job>("undo-import", "reviewer", { import_id: job.id });
    expect(undone.kept?.problems).toEqual([
      {
        record_id: kept.id,
        attribute: "Email",
        message: "Email must be an email address, such as name@example.org.",
      },
    ]);
    const now = await h.run<{ items: { values: Record<string, unknown> }[] }>(
      "get-records-by-ids",
      "reviewer",
      { ids: [kept.id] },
    );
    expect(now.items[0]?.values.email).toBe("new@example.org");
    await h.run("archive-attribute", "admin", { attribute_id: email.id });
  });

  it("keeps the name an import gave a Party that had none, since a Party's name is required (review S7)", async () => {
    const party = h.organization.partyObjectId;
    await h.run("create-attribute", "admin", {
      object_id: party,
      name: "Import code",
      slug: "import_code",
      type: "text",
      is_unique: true,
    });
    // A Party made before its name was required: its Name not required while it is made.
    const nameRequired = (on: boolean) =>
      h.sql("admin", (tx) =>
        tx.execute(
          sql`UPDATE attributes SET is_required = ${on} WHERE object_id = ${party} AND slug = 'name' AND is_builtin`,
        ),
      );
    await nameRequired(false);
    const nameless = (
      await h.run<{ id: string }>("create-record", "admin", {
        object_id: party,
        values: { import_code: "N-1" },
      })
    ).id;
    await nameRequired(true);
    const job = await h.run<Job>("create-import", "admin", {
      object_id: party,
      file_name: "parties.csv",
      text: ["Name,Import code", "Now named,N-1"].join("\n"),
    });
    expect(job.counts).toEqual({ create: 0, update: 1, skip: 0, left_empty: 0 });
    await apply(job, "admin");
    const undone = await h.run<Job>("undo-import", "admin", { import_id: job.id });
    expect(undone.kept?.problems).toEqual([
      expect.objectContaining({ record_id: nameless, attribute: "Name" }),
    ]);
    const named = await h.run<{ items: { title: string | null }[] }>(
      "get-records-by-ids",
      "admin",
      {
        ids: [nameless],
      },
    );
    expect(named.items[0]?.title).toBe("Now named");
  });
  it("moves a record's last change when an import writes its values, and again when its Undo puts them back (records-lists 5.5)", async () => {
    const zulu = await h.run<{ id: string }>("create-record", "admin", {
      object_id: objectId,
      values: { name: "Zulu", code: "Z-1", spend: 1, tax: "T-9" },
    });
    const stamp = () =>
      h
        .sql("system", (tx) =>
          rows<{ at: Date }>(tx, sql`SELECT updated_at AS at FROM records WHERE id = ${zulu.id}`),
        )
        .then((r) => r[0]?.at.getTime() ?? 0);
    const was = await stamp();
    h.clock.advance(1000);
    const job = await start(["Name,Code,Spend,Tax id", "Zulu,Z-1,42,T-9"].join("\n"));
    await apply(job);
    const applied = await stamp();
    expect(applied).toBeGreaterThan(was);
    h.clock.advance(1000);
    await h.run("undo-import", "reviewer", { import_id: job.id });
    expect(await stamp()).toBeGreaterThan(applied);
  });
});
