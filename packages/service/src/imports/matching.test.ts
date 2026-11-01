import { IMPORT_APPLY_AT_ONCE_CELLS } from "@ofrecord/schemas/contracts/imports";
import { importTooLarge } from "@ofrecord/schemas/limits";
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
    matched_by: string | null;
    problems: { column: number | null; message: string }[];
  }[];
  discarded_at: string | null;
  applying_at: string | null;
  apply_error: string | null;
  kept: { records: number; values: number; problems: unknown[] } | null;
  defaults_left_out: { attribute: string; why: string; records: number }[];
  too_large: string | null;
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
      expect(job.counts).toEqual({ create: 0, update: 1, skip: 1, left_empty: 0 });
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
      expect(job.counts).toEqual({ create: 1, update: 0, skip: 2, left_empty: 0 });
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
      expect(asked.counts).toEqual({ create: 0, update: 1, skip: 2, left_empty: 0 });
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
      expect(job.counts).toEqual({ create: 1, update: 0, skip: 0, left_empty: 0 });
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
        h.run("apply-import", "admin", {
          import_id: job.id,
          expected: job.counts,
          plan_version: discarded.plan_version,
        }),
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

  describe("after the re-check", () => {
    it("lets the corrected row under a bad one update the record (R2-S1, the reviewer's probe)", async () => {
      const prob = await make({ name: "Prob Co", email: ["was@example.org"] });
      const job = await map(
        await start("Name,Email\nProb Co,not an address\nProb Co,good@example.org"),
        { on_match: "update" },
      );
      expect(job.counts).toEqual({ create: 0, update: 1, skip: 1, left_empty: 0 });
      expect(job.rows[0]).toMatchObject({ outcome: "skip", skip_reason: "problem" });
      expect(job.rows[0]?.problems.map((p) => p.column)).toEqual([1]);
      expect(job.rows[1]).toMatchObject({
        outcome: "update",
        record_id: prob.id,
        matched_by: "name",
      });
      await apply(job);
      expect((await valuesOf(prob.id)).email).toEqual(["good@example.org"]);
    });

    it("says a later row's claim at the unique column that found it (R2-N4)", async () => {
      await make({ name: "Coded Twice", code: "C-2" });
      const job = await start("Name,Code\nFirst,C-2\nSecond,C-2");
      expect(job.rows[1]).toMatchObject({ outcome: "skip" });
      expect(job.rows[1]?.problems.every((p) => p.column === 1)).toBe(true);
    });

    it("lets only the importer discard or restore their draft (R2-S2)", async () => {
      const theirs = await start("Name\nRequester draft", "requester", "theirs.csv");
      const refused = await failure(h.run("discard-import", "admin", { import_id: theirs.id }));
      expect(isServiceError(refused, "not_permitted")).toBe(true);
      await h.run("discard-import", "requester", { import_id: theirs.id });
      const restore = await failure(h.run("restore-import", "admin", { import_id: theirs.id }));
      expect(isServiceError(restore, "not_permitted")).toBe(true);
      const back = await h.run<Job>("restore-import", "requester", { import_id: theirs.id });
      expect(back.discarded_at).toBeNull();
    });

    it("lets only the importer press Import, as only they discard (R3-N4)", async () => {
      const theirs = await start("Name\nRequester's own", "requester", "own.csv");
      const refused = await failure(apply(theirs, "admin"));
      expect(isServiceError(refused, "not_permitted")).toBe(true);
      const applied = await apply(theirs, "requester");
      expect(applied).toMatchObject({
        status: "applied",
        applied_by_actor_id: h.people.requester.id,
      });
    });

    it("says in its result each default its new records left out, once for the import (R3-N5)", async () => {
      await h.sql("admin", (tx) =>
        tx.execute(
          sql`UPDATE attributes SET default_value = '["not an address"]'::jsonb
               WHERE object_id = ${vendors} AND slug = 'email'`,
        ),
      );
      try {
        const applied = await apply(await start("Name\nLeft One\nLeft Two"));
        expect(applied.defaults_left_out).toEqual([
          { attribute: "email", why: expect.any(String), records: 2 },
        ]);
        expect((await valuesOf(applied.rows[0]?.record_id as string)).email ?? []).toEqual([]);
      } finally {
        await h.sql("admin", (tx) =>
          tx.execute(
            sql`UPDATE attributes SET default_value = NULL WHERE object_id = ${vendors} AND slug = 'email'`,
          ),
        );
      }
    });

    it("gives the records an import makes their attributes' defaults, a required one too (R2-S3)", async () => {
      const object = await h.run<{ id: string }>("create-object", "admin", {
        project_id: h.organization.projectId,
        name: "Desk",
        plural_name: "Desks",
        slug: "desk",
      });
      await h.run("create-attribute", "admin", {
        object_id: object.id,
        name: "Name",
        slug: "name",
        type: "text",
      });
      await h.run("create-attribute", "admin", {
        object_id: object.id,
        name: "Floor",
        slug: "floor",
        type: "text",
        is_required: true,
        default_value: "Ground",
      });
      const job = await h.run<Job>("create-import", "admin", {
        object_id: object.id,
        file_name: "benches.csv",
        text: "Name\nCorner desk",
      });
      expect(job.counts).toEqual({ create: 1, update: 0, skip: 0, left_empty: 0 });
      const applied = await apply(job);
      expect((await valuesOf(applied.rows[0]?.record_id as string)).floor).toBe("Ground");
    });

    it("tells create-record's caller a default the check left out (R2-N8)", async () => {
      await h.sql("admin", (tx) =>
        tx.execute(
          sql`UPDATE attributes SET default_value = '["not an address"]'::jsonb
               WHERE object_id = ${vendors} AND slug = 'email'`,
        ),
      );
      try {
        const made = await h.run<{ defaults_left_out?: { attribute: string }[] }>(
          "create-record",
          "admin",
          { object_id: vendors, values: { name: "Told Co" } },
        );
        expect(made.defaults_left_out?.map((d) => d.attribute)).toEqual(["email"]);
      } finally {
        await h.sql("admin", (tx) =>
          tx.execute(
            sql`UPDATE attributes SET default_value = NULL WHERE object_id = ${vendors} AND slug = 'email'`,
          ),
        );
      }
    });
  });

  describe("a large import applied in the background (R2-S4, R3)", () => {
    // Past the cells written at once, one column a row (R3-S1's threshold).
    const many = IMPORT_APPLY_AT_ONCE_CELLS + 10;
    const big = (prefix: string) =>
      ["Name", ...Array.from({ length: many }, (_, i) => `${prefix} ${i + 1}`)].join("\n");
    const inbox = (person: "admin" | "requester") =>
      h.run<{
        items: {
          main: { kind: string; reason: string; import?: { id: string } | null };
          others: { kind: string; reason: string; import?: { id: string } | null }[];
        }[];
      }>("list-inbox", person, { kinds: ["import_done"] });

    it("applies more cells than the threshold as one job as its importer, refuses changes meanwhile, and tells them in their Inbox", async () => {
      const job = await start(big("Bulk"));
      const asked = await h.runFull<Job>(
        "apply-import",
        "admin",
        { import_id: job.id, expected: job.counts, plan_version: job.plan_version },
        { apiVersion: "2026-10-21" },
      );
      expect(asked.body).toMatchObject({ status: "draft" });
      expect(asked.body.applying_at).not.toBeNull();
      // The job plans at the version Import was pressed at (R3-N7).
      const queued = await h.sql("system", (tx) =>
        tx.execute(
          sql`SELECT payload FROM jobs WHERE kind = 'apply-import' AND payload->>'import_id' = ${job.id}`,
        ),
      );
      expect(queued.rows).toEqual([
        { payload: expect.objectContaining({ api_version: "2026-10-21" }) },
      ]);
      // Nothing is written until the job runs, and the import takes no other change meanwhile.
      const refused = await failure(map(job, { mapping: ["name"] }));
      expect((refused as ServiceError).details.refusal).toMatchObject({ code: "import-done" });
      const listed = await h.run<{ items: { title: string }[]; total: number | null }>(
        "list-records",
        "admin",
        { object_id: vendors, q: "Bulk 26" },
      );
      expect(listed.total).toBe(0);
      await h.drain();
      const done = await h.run<Job>("get-import", "admin", { import_id: job.id });
      expect(done).toMatchObject({ status: "applied", applying_at: null });
      expect(done.counts.create).toBe(many);
      const told = (await inbox("admin")).items.flatMap((g) => [g.main, ...g.others]);
      expect(told.find((n) => n.import?.id === job.id)?.reason).toMatch(/is done: [\d,]+ created/);
      // Undone from its list like any import, confirmed since it is more than 15 records, and as
      // large as its apply, so in the background too (eow-c C10): applied until the job runs.
      const undoing = await h.run<Job & { undoing_at: string | null }>("undo-import", "admin", {
        import_id: job.id,
        confirm: true,
      });
      expect(undoing).toMatchObject({ status: "applied" });
      expect(undoing.undoing_at).not.toBeNull();
      const again = await failure(
        h.run("undo-import", "admin", { import_id: job.id, confirm: true }),
      );
      expect((again as ServiceError).details.refusal).toMatchObject({ code: "import-done" });
      await h.drain();
      const undone = await h.run<Job & { undoing_at: string | null }>("get-import", "admin", {
        import_id: job.id,
      });
      expect(undone).toMatchObject({ status: "undone", undoing_at: null });
      const archived = await h.sql("system", (tx) =>
        tx.execute(
          sql`SELECT count(*)::int AS n FROM records WHERE import_id = ${job.id} AND archived_at IS NOT NULL`,
        ),
      );
      expect(archived.rows).toEqual([{ n: many }]);
      const toldUndone = (await inbox("admin")).items.flatMap((g) => [g.main, ...g.others]);
      expect(toldUndone.filter((n) => n.import?.id === job.id).map((n) => n.reason)).toContainEqual(
        expect.stringMatching(new RegExp(`is undone: ${many.toLocaleString("en-US")} archived`)),
      );
    });

    // eow-c review nits: a background Undo reads its day again when it runs, and one refused is
    // set aside with why, so a later press makes a job of its own.
    it("refuses a background Undo whose day passed before it ran, and lets Undo be pressed again", async () => {
      const job = await start(big("Late"));
      await h.run("apply-import", "admin", {
        import_id: job.id,
        expected: job.counts,
        plan_version: job.plan_version,
      });
      await h.drain();
      const asked = await h.run<Job & { undoing_at: string | null }>("undo-import", "admin", {
        import_id: job.id,
        confirm: true,
      });
      expect(asked.undoing_at).not.toBeNull();
      h.clock.advance(24 * 60 * 60_000);
      await h.drain();
      const late = await h.run<Job & { undoing_at: string | null; undo_error: string | null }>(
        "get-import",
        "admin",
        { import_id: job.id },
      );
      expect(late).toMatchObject({ status: "applied", undoing_at: null });
      expect(late.undo_error).toMatch(/The day to undo this import has passed/);
    });

    it("refuses an import past the values one transaction writes, saying how to split it (R3-S1)", async () => {
      const object = await h.run<{ id: string }>("create-object", "admin", {
        project_id: h.organization.projectId,
        name: "Seat",
        plural_name: "Seats",
        slug: "seat",
      });
      // 5,000 rows of 61 columns, 305,000 values, just past the ceiling.
      const slugs = ["name", ...Array.from({ length: 60 }, (_, i) => `c${i}`)];
      for (const slug of slugs)
        await h.run("create-attribute", "admin", {
          object_id: object.id,
          name: slug === "name" ? "Name" : slug.toUpperCase(),
          slug,
          type: "text",
        });
      const rows = Array.from({ length: 5000 }, (_, i) =>
        slugs.map((s) => (s === "name" ? `n${i}` : "x")).join(","),
      );
      const job = await h.run<Job>("create-import", "admin", {
        object_id: object.id,
        file_name: "seats.csv",
        text: [slugs.map((s) => (s === "name" ? "Name" : s.toUpperCase())).join(","), ...rows].join(
          "\n",
        ),
      });
      expect(job.counts.create).toBe(5000);
      // Said in the import's answer before Import, from create-import on (R4-N2).
      expect(job.too_large).toBe(
        importTooLarge({ added: 5000 * slugs.length, replaced: 0, rows: 5000 }),
      );
      const refused = await failure(apply(job));
      expect(refused.details.refusal).toEqual({
        code: "import-too-large",
        message: importTooLarge({ added: 5000 * slugs.length, replaced: 0, rows: 5000 }),
      });
      // Fewer columns mapped, it fits.
      const fewer = await map(job, { mapping: ["name", "c0", ...slugs.slice(2).map(() => null)] });
      expect(fewer.too_large).toBeNull();
    }, 120_000);

    it("weighs what an apply writes: the same file back weighs nothing, its every value changed twice (eow-b R2-S2)", async () => {
      const object = await h.run<{ id: string }>("create-object", "admin", {
        project_id: h.organization.projectId,
        name: "Bench",
        plural_name: "Benches",
        slug: "bench",
      });
      // 2,600 rows of 61 columns: 158,600 values to create, and to replace every one but the name
      // 156,000 written and 156,000 closed, 312,000, past the ceiling.
      const slugs = ["name", ...Array.from({ length: 60 }, (_, i) => `d${i}`)];
      for (const slug of slugs)
        await h.run("create-attribute", "admin", {
          object_id: object.id,
          name: slug === "name" ? "Name" : slug.toUpperCase(),
          slug,
          type: "text",
        });
      const file = (value: string) =>
        [
          slugs.map((s) => (s === "name" ? "Name" : s.toUpperCase())).join(","),
          ...Array.from({ length: 2600 }, (_, i) =>
            slugs.map((s) => (s === "name" ? `Bench ${i}` : value)).join(","),
          ),
        ].join("\n");
      const made = await h.run<Job>("create-import", "admin", {
        object_id: object.id,
        file_name: "benches.csv",
        text: file("x"),
      });
      expect(made.too_large).toBeNull();
      await apply(made);
      await h.drain();
      const again = (value: string) =>
        h
          .run<Job>("create-import", "admin", {
            object_id: object.id,
            file_name: "benches.csv",
            text: file(value),
          })
          .then((job) => map(job, { on_match: "update" }));
      // The file exported and imported back as it is: every row updates, and writes nothing.
      const same = await again("x");
      expect(same.counts.update).toBe(2600);
      expect(same.too_large).toBeNull();
      const changed = await again("y");
      expect(changed.too_large).toBe(
        importTooLarge({ added: 2600 * 60, replaced: 2600 * 60, rows: 2600 }),
      );
    }, 240_000);

    it("answers a change to the import with why at once while its apply holds it (R3-S2)", async () => {
      const job = await start(big("Held"));
      expect((await apply(job)).applying_at).not.toBeNull();
      // The job's transaction holds the import's row for its whole length; here, a session that does.
      let release = () => {};
      const holding = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked = () => {};
      const isLocked = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const holder = h.sql("admin", async (tx) => {
        await tx.execute(sql`SELECT id FROM import_jobs WHERE id = ${job.id} FOR UPDATE`);
        locked();
        await holding;
      });
      await isLocked;
      try {
        const began = performance.now();
        const mapped = await failure(map(job, { mapping: ["name"] }));
        const discarded = await failure(h.run("discard-import", "admin", { import_id: job.id }));
        expect(mapped.details.refusal).toMatchObject({ code: "import-done" });
        expect(discarded.details.refusal).toMatchObject({ code: "import-done" });
        // Well inside the lock's 5 s wait: neither waited on it.
        expect(performance.now() - began).toBeLessThan(2_000);
      } finally {
        release();
        await holder;
      }
      await h.drain();
    });

    it("sets the import back with why, applying nothing, when its plan moved before the job ran, and answers the plan it kept meanwhile", async () => {
      const job = await start(big("Moved"));
      const asked = await apply(job);
      expect(asked.applying_at).not.toBeNull();
      // Someone makes a record of one of its names first: the counts the importer saw no longer hold.
      await make({ name: "Moved 1" });
      // While it applies, the import answers the plan as Import was pressed, not planned again (R3-S4).
      const meanwhile = await h.run<Job>("get-import", "admin", { import_id: job.id });
      expect(meanwhile.counts).toEqual(job.counts);
      await h.drain();
      const back = await h.run<Job>("get-import", "admin", { import_id: job.id });
      expect(back).toMatchObject({ status: "draft", applying_at: null });
      expect(back.apply_error).toMatch(/changed since the preview/);
      expect(back.counts).not.toEqual(job.counts);
      const listed = await h.run<{ total: number | null }>("list-records", "admin", {
        object_id: vendors,
        q: "Moved 2",
      });
      expect(listed.total).toBe(0);
      const told = (await inbox("admin")).items.flatMap((g) => [g.main, ...g.others]);
      expect(told.find((n) => n.import?.id === job.id)?.reason).toMatch(/could not be applied/);
    });
  });
});
