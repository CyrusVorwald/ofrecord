import { checkElement } from "@ofrecord/schemas/value-checks";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ServiceError } from "../errors.ts";
import { createHarness, failure, type Harness, hasDatabase } from "../testing/harness.ts";

interface Job {
  id: string;
  plan_version: number;
  status: string;
  columns: { name: string; attribute: string | null; auto_mapped: boolean }[];
  counts: { create: number; update: number; skip: number };
  on_match: string;
  possible_duplicates: { attribute: string; count: number; names: string[] } | null;
  rows: {
    row: number;
    outcome: string;
    record_id: string | null;
    problems: { column: number | null; message: string }[];
  }[];
  values: { column: number; raw: string; problem: string | null }[];
}

/** The walkthrough's file (records-lists task 6): a new party, a bad email, and a duplicate. */
const FILE = [
  "Organization name,Type,E-mail,Phone number,City",
  "Juniper Ridge Food Bank,Organization,info@juniper.example.org,+1 202 555 0143,Arlington",
  "Bad Mail Pantry,Organization,not-an-email,202 555 0144,Reston",
  "brindle creek  food pantry,Organization,hello@brindle.example.org,202-555-0145,Fairfax",
].join("\n");

/** The paths of a refusal's issues. */
const pathsOf = (error: unknown) =>
  ((error as ServiceError).details.issues as { path: unknown[] }[]).map((i) => i.path);

const refusal = (name: string, type: string, value: string) => {
  const checked = checkElement({ name, type, config: {} }, value);
  return checked.ok ? "" : checked.message;
};

// Records-lists part 4 (S5): an import maps headers by common names, matches rows by name, judges
// emails and phones as every record write does, fills parts of an address, and is listed.
describe.skipIf(!hasDatabase())("an import that maps and matches", () => {
  let h: Harness;
  let partyId: string;
  let brindleId: string;
  beforeAll(async () => {
    h = await createHarness();
    partyId = h.organization.partyObjectId;
    const brindle = await h.run<{ id: string }>("create-record", "admin", {
      object_id: partyId,
      values: {
        name: "Brindle Creek Food Pantry",
        address: { line1: "12 Mill Road", city: "Vienna" },
      },
    });
    brindleId = brindle.id;
  });
  afterAll(() => h?.close());

  const start = (text = FILE, file_name = "parties.csv") =>
    h.run<Job>("create-import", "admin", { object_id: partyId, file_name, text });

  it("maps the walkthrough's headers by common names, each marked as matched by name", async () => {
    const job = await start();
    expect(job.columns.map((c) => [c.attribute, c.auto_mapped])).toEqual([
      ["name", true],
      ["kind", true],
      ["email", true],
      ["phone", true],
      ["address.city", true],
    ]);
    const moved = await h.run<Job>("map-import", "admin", {
      import_id: job.id,
      mapping: ["name", "kind", "email", null, "address.city"],
    });
    expect(moved.columns.map((c) => c.auto_mapped)).toEqual([true, true, true, false, true]);
  });

  it("skips a row whose name a party already has by default, and a row whose email is not one", async () => {
    const job = await start();
    expect(job.on_match).toBe("skip");
    expect(job.possible_duplicates).toEqual({
      attribute: "name",
      count: 1,
      names: ["Brindle Creek Food Pantry"],
    });
    expect(job.counts).toEqual({ create: 1, update: 0, skip: 2, left_empty: 0 });
    const [, bad, duplicate] = job.rows;
    expect(bad).toMatchObject({ outcome: "skip" });
    expect(bad?.problems).toEqual([
      { column: 2, message: refusal("Email", "email", "not-an-email") },
    ]);
    expect(duplicate).toMatchObject({ outcome: "skip", record_id: null });
    expect(duplicate?.problems.map((p) => p.column)).toEqual([0]);
    // The bad address is listed for review, where it may be skipped and its row imported.
    expect(job.values).toContainEqual(
      expect.objectContaining({ column: 2, raw: "not-an-email", problem: expect.any(String) }),
    );
    const reviewed = await h.run<Job>("review-import", "admin", {
      import_id: job.id,
      column: 2,
      raw: "not-an-email",
      skip: true,
    });
    expect(reviewed.counts).toEqual({ create: 2, update: 0, skip: 1, left_empty: 0 });
  });

  it("updates the matched party when asked, laying the city over the address it holds", async () => {
    const job = await start(
      "Name,City,Postcode\nBrindle Creek Food Pantry,Fairfax,22030",
      "brindle.csv",
    );
    expect(job.columns.map((c) => c.attribute)).toEqual([
      "name",
      "address.city",
      "address.postal_code",
    ]);
    const update = await h.run<Job>("map-import", "admin", {
      import_id: job.id,
      mapping: ["name", "address.city", "address.postal_code"],
      on_match: "update",
    });
    expect(update.on_match).toBe("update");
    expect(update.rows[0]).toMatchObject({ outcome: "update", record_id: brindleId });
    await h.run("apply-import", "admin", {
      import_id: job.id,
      expected: update.counts,
      plan_version: update.plan_version,
    });
    const record = await h.run<{ items: { values: Record<string, unknown> }[] }>(
      "get-records-by-ids",
      "admin",
      { ids: [brindleId] },
    );
    expect(record.items[0]?.values.address).toEqual({
      line1: "12 Mill Road",
      city: "Fairfax",
      postal_code: "22030",
    });
  });

  it("creates the row anyway when asked, and refuses a whole address or two columns on one part", async () => {
    const job = await start("Name,City\nBrindle Creek Food Pantry,Fairfax", "again.csv");
    const create = await h.run<Job>("map-import", "admin", {
      import_id: job.id,
      mapping: ["name", "address.city"],
      on_match: "create",
    });
    expect(create.counts).toEqual({ create: 1, update: 0, skip: 0, left_empty: 0 });
    const refused = await failure(
      h.run("map-import", "admin", {
        import_id: job.id,
        mapping: ["address.city", "address.city"],
      }),
    );
    expect(pathsOf(refused)).toEqual([["mapping", 1]]);
    const whole = await failure(
      h.run("map-import", "admin", { import_id: job.id, mapping: ["name", "address"] }),
    );
    expect(pathsOf(whole)).toEqual([["mapping", 1]]);
  });

  it("refuses an email that is not one and a phone that is not one, in create-record and update-record", async () => {
    const made = await failure(
      h.run("create-record", "admin", {
        object_id: partyId,
        values: { name: "Odd Pantry", email: ["not-an-email"] },
      }),
    );
    expect(made).toMatchObject({ code: "invalid" });
    const changed = await failure(
      h.run("update-record", "admin", { record_id: brindleId, values: { phone: ["call me"] } }),
    );
    expect(changed).toMatchObject({ code: "invalid" });
  });

  it("lists an object's imports newest first, to whoever may read them, and names an import in a value's history", async () => {
    const applied = await start("Name\nKestrel Hollow Pantry", "kestrel.csv");
    await h.run("apply-import", "admin", {
      import_id: applied.id,
      expected: applied.counts,
      plan_version: applied.plan_version,
    });
    const draft = await start("Name\nNever Imported", "draft.csv");
    const listed = await h.run<{
      items: { id: string; status: string; file_name: string; counts: unknown }[];
    }>("list-imports", "admin", { object_id: partyId });
    expect(listed.items.slice(0, 2)).toMatchObject([
      { id: draft.id, status: "draft", counts: null },
      { id: applied.id, status: "applied", counts: { create: 1, update: 0, skip: 0 } },
    ]);
    // The requester may not import a party, so no import of one is theirs to read.
    const theirs = await h.run<{ items: unknown[] }>("list-imports", "requester", {
      object_id: partyId,
    });
    expect(theirs.items).toEqual([]);
    const kestrel = await h.run<{ items: { id: string; title: string }[] }>(
      "list-records",
      "admin",
      { object_id: partyId, q: "Kestrel" },
    );
    const history = await h.run<{ items: { import: { id: string; file_name: string } | null }[] }>(
      "get-record-history",
      "admin",
      { record_id: kestrel.items[0]?.id },
    );
    expect(history.items[0]?.import).toEqual({ id: applied.id, file_name: "kestrel.csv" });
  });
});
