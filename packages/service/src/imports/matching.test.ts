import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError, type ServiceError } from "../errors.ts";
import { asOwner, createHarness, failure, type Harness, hasDatabase } from "../testing/harness.ts";

interface Job {
  id: string;
  status: string;
  plan_version: number;
  match_by: string | null;
  on_match: string;
  counts: { create: number; update: number; skip: number };
  possible_duplicates: { count: number; names: string[] } | null;
  columns: { attribute: string | null }[];
  rows: {
    row: number;
    outcome: string;
    record_id: string | null;
    skip_reason: string | null;
    problems: { column: number | null; message: string }[];
  }[];
  discarded_at: string | null;
  kept: { records: number; values: number; problems: unknown[] } | null;
}

type Values = Record<string, unknown>;

// Records-lists part 4, after review: one record is updated by one row, new rows sharing a name
// merge, an apply proves the plan it applies, a list's own Record ID matches exactly, an Undo of
// many is confirmed, a draft is discarded and restored, and email and phone are judged by version.
describe.skipIf(!hasDatabase())("an import's matching, after review", () => {
  let h: Harness;
  let vendors: string;
  beforeAll(async () => {
    h = await createHarness();
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Vendor",
      plural_name: "Vendors",
      slug: "vendor",
    });
    vendors = object.id;
    const attribute = (input: Values) =>
      h.run("create-attribute", "admin", { object_id: vendors, ...input });
    await attribute({ name: "Name", slug: "name", type: "text", is_required: true });
    await attribute({ name: "Email", slug: "email", type: "email", is_multi_value: true });
    await attribute({ name: "Code", slug: "code", type: "text", is_unique: true });
    await attribute({ name: "Site", slug: "site", type: "location" });
  });
  afterAll(() => h?.close());

  const make = (values: Values, person: "admin" | "requester" = "admin") =>
    h.run<{ id: string }>("create-record", person, { object_id: vendors, values });
  const start = (text: string, person: "admin" | "requester" = "admin", file_name = "v.csv") =>
    h.run<Job>("create-import", person, { object_id: vendors, file_name, text });
  const map = (job: Job, extra: Values = {}) =>
    h.run<Job>("map-import", "admin", {
      import_id: job.id,
      mapping: job.columns.map((c) => c.attribute),
      ...extra,
    });
  const apply = async (job: Job, person: "admin" | "requester" = "admin") => {
    const applied = await h.run<Job>("apply-import", person, {
      import_id: job.id,
      expected: job.counts,
      plan_version: job.plan_version,
    });
    h.clock.advance(1000);
    return applied;
  };
  const valuesOf = async (id: string) =>
    (await h.run<{ items: { values: Values }[] }>("get-records-by-ids", "admin", { ids: [id] }))
      .items[0]?.values ?? {};

  describe("one record is updated by one row of the file (review B1)", () => {
    it("skips a later row naming a record an earlier row updates, and its Undo puts back every value", async () => {
      const twice = await make({ name: "Twice Pantry", email: ["orig@example.org"] });
      const job = await map(
        await start("Name,Email\nTwice Pantry,first@example.org\nTwice Pantry,second@example.org"),
        { on_match: "update" },
      );
      expect(job.counts).toEqual({ create: 0, update: 1, skip: 1 });
      expect(job.rows[1]).toMatchObject({ outcome: "skip", skip_reason: "problem" });
      expect(job.rows[1]?.problems.map((p) => p.column)).toEqual([0]);
      const applied = await apply(job);
      expect((await valuesOf(twice.id)).email).toEqual(["first@example.org"]);
      const undone = await h.run<Job>("undo-import", "admin", { import_id: applied.id });
      expect(undone.kept).toMatchObject({ values: 0 });
      expect((await valuesOf(twice.id)).email).toEqual(["orig@example.org"]);
    });

    it("merges new rows sharing a name into the first, as Attio's import merges them", async () => {
      const job = await start(
        "Name,Email\nMerge Co,a@example.org\nmerge co,b@example.org\nMERGE  CO,a@example.org",
      );
      expect(job.counts).toEqual({ create: 1, update: 0, skip: 2 });
      expect(job.rows.slice(1).map((r) => r.skip_reason)).toEqual(["merged", "merged"]);
      const applied = await apply(job);
      const created = applied.rows[0]?.record_id as string;
      expect((await valuesOf(created)).email).toEqual(["a@example.org", "b@example.org"]);
    });
  });

  describe("an apply proves the plan it applies (review B2)", () => {
    it("refuses a plan version that moved since the preview, with the plan as it is now", async () => {
      const job = await start("Name,Email\nVersioned Co,v@example.org");
      const first = await map(job, { mapping: ["name", null] });
      const second = await map(job, { mapping: ["name", "email"] });
      expect(second.plan_version).toBe(first.plan_version + 1);
      // Two mappings that count the same: only the version tells them apart.
      expect(second.counts).toEqual(first.counts);
      const stale = await failure(
        h.run("apply-import", "admin", {
          import_id: job.id,
          expected: first.counts,
          plan_version: first.plan_version,
        }),
      );
      expect(isServiceError(stale, "conflict")).toBe(true);
      expect((stale as ServiceError).details.current).toMatchObject({
        plan_version: second.plan_version,
      });
      await apply(second);
    });
  });

  describe("a list's own Record ID (owner decision a)", () => {
    it("updates the record it names with no choice made, and skips an id it may not read as one that is nowhere", async () => {
      const own = await make({ name: "Id Pantry" });
      const theirs = await make({ name: "Hidden Pantry" });
      const party = await h.run<{ id: string }>("create-record", "admin", {
        object_id: h.organization.partyObjectId,
        values: { name: "Elsewhere" },
      });
      const nowhere = "01a1f000-0000-7000-8000-000000000001";
      const file = [
        "Record ID,Name",
        `${own.id},Id Pantry renamed`,
        `${nowhere},Ghost`,
        `${party.id},Tampered`,
        `${own.id},Again`,
      ].join("\n");
      const job = await start(file);
      expect(job.match_by).toBe("record_id");
      expect(job.rows.map((r) => r.outcome)).toEqual(["update", "skip", "skip", "skip"]);
      expect(job.rows[1]?.problems).toEqual(job.rows[2]?.problems);
      // The requester reads only what they made: the admin's record reads as one that is nowhere.
      const mine = await make({ name: "Requester Pantry" }, "requester");
      const asked = await start(
        `Record ID,Name\n${theirs.id},Peek\n${nowhere},Ghost\n${mine.id},Mine`,
        "requester",
      );
      expect(asked.counts).toEqual({ create: 0, update: 1, skip: 2 });
      expect(asked.rows[0]?.problems).toEqual(asked.rows[1]?.problems);
      await apply(job);
      expect((await valuesOf(own.id)).name).toBe("Id Pantry renamed");
    });
  });

  describe("row security and precedence (review S7)", () => {
    it("never matches nor names a record the importer cannot read", async () => {
      await make({ name: "Secret Co" });
      const job = await start("Name\nSecret Co", "requester");
      expect(job.possible_duplicates).toBeNull();
      expect(job.counts).toEqual({ create: 1, update: 0, skip: 0 });
    });

    it("matches by a unique attribute before the name", async () => {
      const coded = await make({ name: "Alpha", code: "U-1" });
      await make({ name: "Beta" });
      const job = await start("Name,Code\nBeta,U-1");
      expect(job).toMatchObject({ match_by: "unique", possible_duplicates: null });
      expect(job.rows[0]).toMatchObject({ outcome: "update", record_id: coded.id });
    });

    it("puts back the whole address an update laid a part over", async () => {
      const sited = await make({
        name: "Sited Co",
        site: { line1: "1 Mill Road", city: "Vienna" },
      });
      const job = await map(await start("Name,City\nSited Co,Fairfax"), {
        mapping: ["name", "site.city"],
        on_match: "update",
      });
      const applied = await apply(job);
      expect((await valuesOf(sited.id)).site).toEqual({ line1: "1 Mill Road", city: "Fairfax" });
      await h.run("undo-import", "admin", { import_id: applied.id });
      expect((await valuesOf(sited.id)).site).toEqual({ line1: "1 Mill Road", city: "Vienna" });
    });

    it("keeps a value someone changed after the import updated a record matched by name", async () => {
      const changed = await make({ name: "Changed Co", email: ["was@example.org"] });
      const job = await map(await start("Name,Email\nChanged Co,import@example.org"), {
        on_match: "update",
      });
      const applied = await apply(job);
      await h.run("update-record", "admin", {
        record_id: changed.id,
        values: { email: ["mine@example.org"] },
      });
      const undone = await h.run<Job>("undo-import", "admin", { import_id: applied.id });
      expect(undone.kept).toMatchObject({ values: 1 });
      expect((await valuesOf(changed.id)).email).toEqual(["mine@example.org"]);
    });

    it("lists to a member who reads only their own records their own imports alone, and nothing to another organization", async () => {
      const admins = await start("Name\nListed by admin");
      const theirs = await start("Name\nListed by requester", "requester");
      const read = (person: "admin" | "requester") =>
        h.run<{ items: { id: string }[] }>("list-imports", person, { object_id: vendors });
      const asRequester = (await read("requester")).items.map((i) => i.id);
      expect(asRequester).toContain(theirs.id);
      expect(asRequester).not.toContain(admins.id);
      expect((await read("admin")).items.map((i) => i.id)).toEqual(
        expect.arrayContaining([admins.id, theirs.id]),
      );
      const other = await createHarness();
      try {
        const refused = await failure(other.run("list-imports", "admin", { object_id: vendors }));
        expect(isServiceError(refused, "not_found")).toBe(true);
      } finally {
        await other.close();
      }
    });
  });

  describe("an Undo of many records is confirmed (review S6)", () => {
    it("refuses an Undo of more than 15 records unconfirmed, saying what it would do", async () => {
      const lines = Array.from({ length: 16 }, (_, i) => `Many ${i + 1}`);
      const applied = await apply(await start(["Name", ...lines].join("\n")));
      const refused = await failure(h.run("undo-import", "admin", { import_id: applied.id }));
      expect((refused as ServiceError).details.refusal).toMatchObject({ code: "undo-unconfirmed" });
      const undone = await h.run<Job>("undo-import", "admin", {
        import_id: applied.id,
        confirm: true,
      });
      expect(undone.status).toBe("undone");
    });
  });

  describe("a draft is discarded and restored (owner decision b)", () => {
    it("leaves the list, refuses to be applied, comes back, and is deleted by the worker a day after", async () => {
      const job = await start("Name\nDiscarded Co", "admin", "discarded.csv");
      const discarded = await h.run<Job>("discard-import", "admin", { import_id: job.id });
      expect(discarded.discarded_at).not.toBeNull();
      const listed = () =>
        h.run<{ items: { id: string }[] }>("list-imports", "admin", { object_id: vendors });
      expect((await listed()).items.map((i) => i.id)).not.toContain(job.id);
      const refused = await failure(
        h.run("apply-import", "admin", { import_id: job.id, expected: job.counts }),
      );
      expect((refused as ServiceError).details.refusal).toMatchObject({ code: "import-done" });
      const restored = await h.run<Job>("restore-import", "admin", { import_id: job.id });
      expect(restored.discarded_at).toBeNull();
      expect((await listed()).items.map((i) => i.id)).toContain(job.id);
      const applied = await apply(restored);
      const done = await failure(h.run("discard-import", "admin", { import_id: applied.id }));
      expect((done as ServiceError).details.refusal).toMatchObject({ code: "import-done" });
      const old = await start("Name\nOld discard", "admin", "old.csv");
      await h.run("discard-import", "admin", { import_id: old.id });
      await asOwner(
        h,
        ["import_jobs"],
        sql.raw(
          `UPDATE import_jobs SET discarded_at = now() - interval '2 days' WHERE id = '${old.id}'`,
        ),
      );
      expect((await h.worker.maintenance())?.imports).toBeGreaterThanOrEqual(1);
      const gone = await failure(h.run("get-import", "admin", { import_id: old.id }));
      expect(isServiceError(gone, "not_found")).toBe(true);
    });
  });

  describe("email and phone values by API version (review S1)", () => {
    it("stores any text for a caller pinned to 2026-10-11, and an import's Undo puts such a value back", async () => {
      // A caller pinned to 2026-10-11, as the router passes the version its request was made at.
      const pinned = h.caller("admin", { apiVersion: "2026-10-11" });
      const old = await h.run<{ id: string }>("create-record", pinned, {
        object_id: vendors,
        values: { name: "Old Mail Co", email: ["old mail"] },
      });
      expect((await valuesOf(old.id)).email).toEqual(["old mail"]);
      const refused = await failure(
        h.run("update-record", "admin", { record_id: old.id, values: { email: ["old mail"] } }),
      );
      expect(isServiceError(refused, "invalid")).toBe(true);
      const job = await map(await start("Name,Email\nOld Mail Co,new@example.org"), {
        on_match: "update",
      });
      const applied = await apply(job);
      const undone = await h.run<Job>("undo-import", "admin", { import_id: applied.id });
      expect(undone.kept).toMatchObject({ values: 0, problems: [] });
      expect((await valuesOf(old.id)).email).toEqual(["old mail"]);
    });

    it("never lets a default the check refuses block a create", async () => {
      // A default set before the check, staged as an administrator, since the check now refuses it.
      const setDefault = (value: unknown) =>
        h.sql("admin", (tx) =>
          tx.execute(
            sql`UPDATE attributes SET default_value = ${value === null ? null : JSON.stringify(value)}::jsonb
                 WHERE object_id = ${vendors} AND slug = 'email'`,
          ),
        );
      await setDefault(["not an address"]);
      try {
        const made = await make({ name: "Defaulted Co" });
        expect((await valuesOf(made.id)).email ?? []).toEqual([]);
      } finally {
        await setDefault(null);
      }
    });
  });
});
