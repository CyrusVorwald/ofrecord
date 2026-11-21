import { uuidv7 } from "@ofrecord/db/ids";
import {
  LIST_EXPORT_PICKED_MAX,
  LIST_EXPORT_ROWS_MAX,
  LIST_EXPORT_SYNC_ROWS,
  LIST_EXPORTS_PER_MINUTE,
} from "@ofrecord/schemas/contracts/exports";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { heldValues } from "../cases/list-columns.ts";
import { isServiceError } from "../errors.ts";
import { readSheet } from "../imports/csv.ts";
import { limitListExports } from "../limiter.ts";
import type { EffectivePermissions } from "../permissions.ts";
import { one, rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { parseCsv } from "../testing/audit-scenario.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  isNotFound,
  isNotPermitted,
  type PurchaseRequest,
  refusedWith,
} from "../testing/harness.ts";
import { assembleExport, exportDeadline, LIST_EXPORT_DEADLINE_MS, readsList } from "./assemble.ts";
import { exportLimits } from "./limits.ts";

/**
 * A list exported as CSV (wave 7, RL-1; export-standard.md): answered at once up to the sync
 * threshold, built in the background past it as its requester, refused past the ceiling; each read
 * as the list reads under the reader's own access, one state of the list, a number as its numeral,
 * every text a spreadsheet would run as a formula led by a quote, and recorded in the audit log.
 */

type Answer =
  | { delivery: "file"; filename: string; csv: string; count: number }
  | {
      delivery: "background";
      count: number;
      export: {
        id: string;
        kind: string;
        status: string;
        filename: string | null;
        filters: Record<string, unknown>;
      };
    };
type File = Extract<Answer, { delivery: "file" }>;

/** A file's rows as cells, the header first, the byte order mark left out. */
const cells = (csv: string) => parseCsv(csv.replace(/^﻿/, ""));

describe.skipIf(!hasDatabase())("a list exported as CSV", () => {
  let h: Harness;
  let purchase: PurchaseRequest;
  let vendorKey: string;
  let amountKey: string;
  let objectId: string;
  const auditOf = (kind: string) =>
    h.sql("admin", (tx) =>
      rows<{ actor_id: string; detail: Record<string, unknown> }>(
        tx,
        sql`SELECT actor_id, detail FROM audit_events WHERE kind = ${kind} ORDER BY id`,
      ),
    );
  const attributeKey = async (slug: string) => {
    const found = await h.sql("admin", (tx) =>
      one<{ id: string }>(
        tx,
        sql`SELECT id FROM attributes WHERE object_id = ${purchase.objectId} AND slug = ${slug}`,
      ),
    );
    return `attribute:${found?.id}`;
  };
  const fileOf = async (exportId: string) => {
    const found = await h.sql("system", (tx) =>
      one<{ storage_key: string; content_type: string; original_name: string }>(
        tx,
        sql`SELECT f.storage_key, f.content_type, f.original_name FROM exports x JOIN files f ON f.id = x.file_id WHERE x.id = ${exportId}`,
      ),
    );
    const stored = found && h.ports.storage.objects.get(found.storage_key);
    if (!found || !stored) throw new Error("The export's file is not in storage.");
    // The byte order mark kept, as the file answered at once has it.
    return { ...found, text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(stored.bytes) };
  };
  /** A new object, of the organization's project or of none. */
  const seatObject = async (projectId: string | null = h.organization.projectId) =>
    (
      await h.run<{ id: string }>("create-object", "admin", {
        ...(projectId ? { project_id: projectId } : {}),
        name: "Seat",
        plural_name: "Seats",
        slug: `seat-${uuidv7().slice(-6)}`,
      })
    ).id;
  /** `n` records of an object made by SQL, many at once, in a project, made at `at` (now). */
  const seatsIn = async (
    objectId: string,
    n: number,
    projectId: string = h.organization.projectId,
    at?: Date,
  ) => {
    const ids = Array.from({ length: n }, () => uuidv7());
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO records (id, organization_id, project_id, object_id, created_by_actor_id, created_at)
            SELECT id, ${h.organization.organizationId}, ${projectId}, ${objectId}, ${h.people.admin.id},
                   ${at ?? h.clock.now()}
              FROM unnest(${uuidArray(ids)}) AS id`,
      ),
    );
    return ids;
  };
  /** Records of a new object made by SQL, many at once. */
  const seats = async (n: number) => {
    const object = await seatObject();
    await seatsIn(object, n);
    return object;
  };

  beforeAll(async () => {
    h = await createHarness();
    purchase = await h.installPurchaseRequest();
    await h.startPurchase({ amount: "120", vendor: "Northgate", item: "Desk lamps" });
    await h.startPurchase({ amount: "80.5", vendor: "=HYPERLINK(1)", item: "=1+1" });
    for (const [vendor, item] of [
      ["+1 555 0100", "Plus lead"],
      ["-dash", "Minus lead"],
      ["\tTab", "Tab lead"],
      ["\rReturn", "Return lead"],
    ])
      await h.startPurchase({ amount: "10", vendor: vendor as string, item: item as string });
    // One the requester did not start, which a requester's list does not hold.
    await h.startPurchase({ amount: "50", vendor: "Pinecrest", item: "Admin chairs", by: "admin" });
    vendorKey = await attributeKey("vendor");
    amountKey = await attributeKey("amount");
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Grant",
      plural_name: "Grants",
      slug: "grant",
    });
    objectId = object.id;
  });
  afterAll(async () => {
    await h?.close();
  });
  // Each test in a window of its own, so the exports' per-minute limit counts only its own.
  beforeEach(() => {
    h?.clock.advance(61_000);
  });

  const listed = (person: "admin" | "requester", input: Record<string, unknown> = {}) =>
    h.run<{ items: { id: string; number: number }[] }>("list-cases", person, {
      project_id: purchase.projectId,
      limit: 200,
      ...input,
    });
  const exportCases = (person: "admin" | "requester", input: Record<string, unknown> = {}) =>
    h.run<Answer>("export-cases", person, { project_id: purchase.projectId, ...input });
  const fileFrom = (answer: Answer): File => {
    if (answer.delivery !== "file") throw new Error("Expected the file at once.");
    return answer;
  };

  it("answers the cases the list holds at once, in its order, a number as its numeral", async () => {
    const made = fileFrom(
      await exportCases("admin", {
        sort: "created",
        direction: "desc",
        columns: [vendorKey, amountKey],
        list_name: "Waiting on me",
      }),
    );
    const [header, ...body] = cells(made.csv);
    expect(header).toEqual([
      "Case",
      "Title",
      "Process",
      "State",
      "Stages",
      "Waiting on",
      "Due",
      "Overdue",
      "Started",
      "Last changed",
      "Vendor",
      "Amount",
      "Amount currency",
    ]);
    const list = await listed("admin", { sort: "created", direction: "desc" });
    expect(body.map((r) => Number(r[0]))).toEqual(list.items.map((c) => c.number));
    expect(made.count).toBe(list.items.length);
    const lamps = body.find((r) => r[1] === "Desk lamps");
    expect(lamps?.slice(10)).toEqual(["Northgate", "120", "USD"]);
    expect(lamps?.[3]).toBe("Active");
    expect(body.find((r) => r[1] === "'=1+1")?.slice(11)).toEqual(["80.5", "USD"]);
    expect(made.filename).toMatch(/^[a-z0-9-]+-waiting-on-me-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it("holds only what the reader's list holds", async () => {
    const mine = fileFrom(await exportCases("requester"));
    const list = await listed("requester");
    expect(
      cells(mine.csv)
        .slice(1)
        .map((r) => Number(r[0])),
    ).toEqual(list.items.map((c) => c.number));
    expect(cells(mine.csv).some((r) => r[1] === "Admin chairs")).toBe(false);
  });

  it("leads every text a spreadsheet would run with a quote, and the import reads it back as written", async () => {
    const made = fileFrom(await exportCases("admin", { columns: [vendorKey] }));
    const [, ...body] = cells(made.csv);
    const vendorOf = (item: string) => body.find((r) => r[1] === item)?.[10];
    expect(vendorOf("Plus lead")).toBe("'+1 555 0100");
    expect(vendorOf("Minus lead")).toBe("'-dash");
    expect(vendorOf("Tab lead")).toBe("'\tTab");
    expect(vendorOf("Return lead")).toBe("'\rReturn");
    expect(body.find((r) => r[1] === "'=1+1")?.[10]).toBe("'=HYPERLINK(1)");
    // The import strips exactly the quote the export added (review S3).
    const sheet = readSheet(made.csv);
    const vendors = sheet.rows.map((r) => r[10]);
    expect(vendors).toEqual(
      expect.arrayContaining(["+1 555 0100", "-dash", "\tTab", "\rReturn", "=HYPERLINK(1)"]),
    );
  });

  it("keeps the search, the instant, the selection, and a process version, and writes a case several groups show once", async () => {
    expect(fileFrom(await exportCases("admin", { q: "lamps" })).count).toBe(1);
    // As the list stood before anything was started: nothing.
    expect(
      fileFrom(await exportCases("admin", { as_of: new Date("2020-01-01").toISOString() })).count,
    ).toBe(0);
    const all = await listed("admin");
    const two = all.items.slice(0, 2).map((c) => c.id);
    const selected = fileFrom(await exportCases("admin", { case_ids: two }));
    expect(selected.count).toBe(2);
    const version = fileFrom(
      await exportCases("admin", { process_version_id: purchase.processVersionId }),
    );
    expect(version.count).toBe(all.items.length);
    const grouped = fileFrom(await exportCases("admin", { group: "stage" }));
    const numbers = cells(grouped.csv)
      .slice(1)
      .map((r) => r[0]);
    expect(new Set(numbers).size).toBe(numbers.length);
    expect(numbers).toHaveLength(all.items.length);
  });

  it("reads a case's values, its record's and its own, as the one join did, now and as of an instant (re-check R3-S1)", async () => {
    const ids = (await listed("admin")).items.map((c) => c.id);
    // A value a case holds itself: a process's own Attribute, on two of the cases.
    const note = await h.run<{ id: string }>("create-attribute", "admin", {
      process_id: purchase.processId,
      name: "Rush note",
      slug: "rush_note",
      type: "text",
    });
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO attribute_values (id, organization_id, project_id, attribute_id, case_id, value, channel, active_from, enforced_unique, created_by_actor_id)
            SELECT gen_random_uuid(), ${h.organization.organizationId}, ${purchase.projectId}, ${note.id}, c, '"Rush"'::jsonb, 'api', ${h.clock.now()}, false, ${h.people.admin.id}
              FROM unnest(${uuidArray(ids.slice(0, 2))}) AS c`,
      ),
    );
    const attributes = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id::text AS id FROM attributes
             WHERE object_id = ${purchase.objectId} OR process_id = ${purchase.processId}`,
      ),
    );
    const joined = (at: Date | null) =>
      h.sql("admin", (tx) =>
        rows<{ case_id: string; attribute_id: string; value: unknown }>(
          tx,
          sql`SELECT c.id AS case_id, v.attribute_id::text AS attribute_id, v.value
                FROM cases c JOIN attribute_values v
                  ON (v.record_id = c.record_id OR v.case_id = c.id)
                 AND (${at}::timestamptz IS NULL AND v.active_until IS NULL
                      OR v.active_from <= ${at}::timestamptz AND (v.active_until IS NULL OR v.active_until > ${at}::timestamptz))
               WHERE c.id = ANY(${uuidArray(ids)}) AND v.attribute_id = ANY(${uuidArray(attributes.map((a) => a.id))})
               ORDER BY c.id, v.attribute_id, v.ordinal`,
        ),
      );
    // Both halves are read: values the cases' records hold, and values a case holds itself.
    const owned = await h.sql("admin", (tx) =>
      one<{ own: number; record: number }>(
        tx,
        sql`SELECT count(*) FILTER (WHERE v.case_id IS NOT NULL)::int AS own,
                   count(*) FILTER (WHERE v.record_id IS NOT NULL)::int AS record
              FROM attribute_values v JOIN cases c ON c.id = ANY(${uuidArray(ids)})
               AND (v.case_id = c.id OR v.record_id = c.record_id)
             WHERE v.attribute_id = ANY(${uuidArray(attributes.map((a) => a.id))})`,
      ),
    );
    expect(owned?.own).toBeGreaterThan(0);
    expect(owned?.record).toBeGreaterThan(0);
    for (const at of [null, h.clock.now()]) {
      const split = await h.inContext("admin", (ctx) =>
        heldValues(
          ctx,
          ids.map((id) => ({ id })),
          attributes,
          at,
        ),
      );
      expect(split.length).toBeGreaterThan(ids.length);
      expect(split).toEqual(await joined(at));
    }
  });

  it("writes no column of an attribute the list does not hold", async () => {
    const grantName = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: objectId,
      name: "Grant code",
      slug: "grant_code",
      type: "text",
    });
    const made = fileFrom(
      await exportCases("admin", { columns: [vendorKey, `attribute:${grantName.id}`] }),
    );
    expect(cells(made.csv)[0]?.slice(10)).toEqual(["Vendor"]);
  });

  it("records an export at once with its count, filters, and delivery", async () => {
    await exportCases("admin", { q: "lamps" });
    expect((await auditOf("cases.exported")).at(-1)).toEqual({
      actor_id: h.people.admin.id,
      detail: {
        project_id: purchase.projectId,
        count: 1,
        list: "Cases",
        delivery: "file",
        filter: { q: "lamps", sort: "created", direction: "asc", group: "none" },
        columns: [],
      },
    });
  });

  it("export-records writes each record's name, the object's columns, and when it was made", async () => {
    const title = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: objectId,
      name: "Title",
      slug: "title",
      type: "text",
    });
    await h.run("update-object", "admin", { object_id: objectId, title_attribute_id: title.id });
    const code = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: objectId,
      name: "Code",
      slug: "code",
      type: "text",
    });
    const awarded = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: objectId,
      name: "Awarded",
      slug: "awarded",
      type: "date",
    });
    const balance = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: objectId,
      name: "Balance",
      slug: "balance",
      type: "number",
    });
    for (const [title, value] of [
      ["Bridge repair", "B-2"],
      ["Arts week", "@SUM(A1)"],
    ])
      await h.run("create-record", "admin", {
        object_id: objectId,
        values: { title, code: value, awarded: "2026-05-03", balance: -1250.5 },
      });
    const made = fileFrom(
      await h.run<Answer>("export-records", "admin", {
        object_id: objectId,
        project_id: h.organization.projectId,
        // Another object's attribute is no column of this list (N6).
        columns: [
          `attribute:${code.id}`,
          `attribute:${awarded.id}`,
          `attribute:${balance.id}`,
          vendorKey,
        ],
      }),
    );
    const [header, ...body] = cells(made.csv);
    expect(header).toEqual(["Record ID", "Name", "Code", "Awarded", "Balance", "Created"]);
    // A negative number is its numeral, which the formula guard leaves as it is (review S3).
    expect(body.map((r) => r.slice(1, 5))).toEqual([
      ["Bridge repair", "B-2", "2026-05-03", "-1250.5"],
      ["Arts week", "'@SUM(A1)", "2026-05-03", "-1250.5"],
    ]);
    expect(made.filename).toMatch(/-grants-\d{4}-\d{2}-\d{2}\.csv$/);
    expect((await auditOf("records.exported")).at(-1)?.detail).toMatchObject({
      object_id: objectId,
      object_name: "Grant",
      count: 2,
      delivery: "file",
      columns: [code.id, awarded.id, balance.id],
    });
    const searched = fileFrom(
      await h.run<Answer>("export-records", "admin", { object_id: objectId, q: "arts" }),
    );
    expect(searched.count).toBe(1);
  });

  it("writes an amount and its currency so the import reads both back (second review S4)", async () => {
    const award = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Award",
      plural_name: "Awards",
      slug: "award",
    });
    const name = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: award.id,
      name: "Name",
      slug: "name",
      type: "text",
    });
    await h.run("update-object", "admin", { object_id: award.id, title_attribute_id: name.id });
    // Every currency Attribute fixes its currency when it is made; two of them, in two.
    const amount = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: award.id,
      name: "Award amount",
      slug: "award_amount",
      type: "currency",
      config: { currency: "EUR" },
    });
    const fee = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: award.id,
      name: "Fee",
      slug: "fee",
      type: "currency",
      config: { currency: "USD" },
    });
    await h.run("create-record", "admin", {
      object_id: award.id,
      values: {
        name: "Bridge repair",
        award_amount: { amount: "1250.5", currency: "EUR" },
        fee: { amount: "20", currency: "USD" },
      },
    });
    const made = fileFrom(
      await h.run<Answer>("export-records", "admin", {
        object_id: award.id,
        columns: [`attribute:${amount.id}`, `attribute:${fee.id}`],
      }),
    );
    expect(cells(made.csv)[0]).toEqual([
      "Record ID",
      "Name",
      "Award amount",
      "Award amount currency",
      "Fee",
      "Fee currency",
      "Created",
    ]);
    const job = await h.run<{
      id: string;
      counts: Record<string, number>;
      rows: { problems: unknown[] }[];
      match_by: string | null;
      plan_version: number;
      columns: { name: string; attribute: string | null; currency_of: string | null }[];
    }>("create-import", "admin", {
      object_id: award.id,
      file_name: made.filename,
      text: made.csv,
    });
    // The mapping step names what the currency columns do, though no Attribute takes them (R3-N3).
    expect(job.columns.map((c) => [c.name, c.attribute, c.currency_of])).toEqual([
      ["Record ID", "@id", null],
      ["Name", "name", null],
      ["Award amount", "award_amount", null],
      ["Award amount currency", null, "award_amount"],
      ["Fee", "fee", null],
      ["Fee currency", null, "fee"],
      ["Created", null, null],
    ]);
    expect(job.rows).toHaveLength(1);
    // The file's row is the list's own record, by its Record ID (owner decision a): with no choice
    // made, it updates that record, and its amounts read back onto it.
    expect(job).toMatchObject({ match_by: "record_id", counts: { create: 0, update: 1, skip: 0 } });
    expect(job.rows[0]?.problems).toEqual([]);
    await h.run("apply-import", "admin", {
      import_id: job.id,
      expected: job.counts,
      plan_version: job.plan_version,
    });
    const back = await h.run<{ items: { values: Record<string, unknown> }[] }>(
      "list-records",
      "admin",
      { object_id: award.id, direction: "desc", limit: 1 },
    );
    expect(back.items[0]?.values).toMatchObject({
      name: "Bridge repair",
      award_amount: { amount: "1250.5", currency: "EUR" },
      fee: { amount: "20", currency: "USD" },
    });
    // A currency cell edited to another than its Attribute's is that row's problem, said.
    const [header, row] = cells(made.csv);
    const edited = [header, row?.map((c, i) => (i === 5 ? "GBP" : c))]
      .map((r) => r?.join(","))
      .join("\r\n");
    const refused = await h.run<{
      rows: { problems: { message: string }[] }[];
    }>("create-import", "admin", { object_id: award.id, file_name: "edited.csv", text: edited });
    expect(refused.rows[0]?.problems.map((p) => p.message)).toEqual([
      expect.stringContaining("USD"),
    ]);
  });

  // Final review C9: a person is written by name and several values by the one separator, and the
  // import reads both back, so re-importing the file changes nothing (owner, 28 October).
  it("writes a person and several values so the import reads them back unchanged", async () => {
    const grant = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Grant",
      plural_name: "Grants",
      slug: "grant-round-trip",
    });
    const attribute = (input: Record<string, unknown>) =>
      h.run<{ id: string }>("create-attribute", "admin", { object_id: grant.id, ...input });
    const name = await attribute({ name: "Name", slug: "name", type: "text" });
    await h.run("update-object", "admin", { object_id: grant.id, title_attribute_id: name.id });
    const owner = await attribute({ name: "Owner", slug: "owner", type: "actor_reference" });
    const areas = await attribute({
      name: "Areas",
      slug: "areas",
      type: "multi_select",
      config: {
        options: [
          { id: "roads", label: "Roads" },
          { id: "parks", label: "Parks" },
          { id: "both", label: "North; South" },
        ],
      },
    });
    await h.run("create-record", "admin", {
      object_id: grant.id,
      values: {
        name: "Ring road",
        owner: { actor_id: h.people.reviewer.id },
        areas: [{ option_id: "roads" }, { option_id: "parks" }, { option_id: "both" }],
      },
    });
    const made = fileFrom(
      await h.run<Answer>("export-records", "admin", {
        object_id: grant.id,
        columns: [`attribute:${owner.id}`, `attribute:${areas.id}`],
      }),
    );
    expect(cells(made.csv)[1]?.slice(2, 4)).toEqual([
      h.people.reviewer.displayName,
      'Roads;Parks;"North; South"',
    ]);
    const job = await h.run<{
      counts: Record<string, number>;
      rows: { problems: unknown[] }[];
    }>("create-import", "admin", {
      object_id: grant.id,
      file_name: made.filename,
      text: made.csv,
    });
    expect(job.counts).toEqual({ create: 0, update: 1, skip: 0, left_empty: 0 });
    expect(job.rows[0]?.problems).toEqual([]);
  });

  it("writes values exact whatever decimal places their attributes show, so the import reads them back", async () => {
    const gauge = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Gauge",
      plural_name: "Gauges",
      slug: "gauge-places",
    });
    const attribute = (input: Record<string, unknown>) =>
      h.run<{ id: string }>("create-attribute", "admin", { object_id: gauge.id, ...input });
    const readings = await attribute({
      name: "Readings",
      slug: "readings",
      type: "number",
      is_multi_value: true,
      config: { decimal_places: 0 },
    });
    const cost = await attribute({
      name: "Cost",
      slug: "cost",
      type: "currency",
      config: { currency: "USD", decimal_places: 0 },
    });
    await h.run("create-record", "admin", {
      object_id: gauge.id,
      values: { readings: [1.25, 3.5], cost: { amount: "80.5", currency: "USD" } },
    });
    const made = fileFrom(
      await h.run<Answer>("export-records", "admin", {
        object_id: gauge.id,
        columns: [`attribute:${readings.id}`, `attribute:${cost.id}`],
      }),
    );
    expect(cells(made.csv)[1]?.slice(2, 5)).toEqual(["1.25;3.5", "80.5", "USD"]);
  });

  it("export-records as of an instant inside an archive leaves the archived column out (re-check minor 1)", async () => {
    const crate = await h.run<{ id: string }>("create-object", "admin", {
      project_id: h.organization.projectId,
      name: "Crate",
      plural_name: "Crates",
      slug: "crate-as-of",
    });
    const made = async (name: string, slug: string) =>
      h.run<{ id: string }>("create-attribute", "admin", {
        object_id: crate.id,
        name,
        slug,
        type: "text",
      });
    await made("Label", "label");
    const code = await made("Code", "code");
    await h.run("create-record", "admin", {
      object_id: crate.id,
      values: { label: "Blue", code: "C-1" },
    });
    h.clock.advance(60_000);
    await h.run("archive-attribute", "admin", { attribute_id: code.id });
    h.clock.advance(60_000);
    const inside = h.clock.now();
    h.clock.advance(60_000);
    await h.run("restore-attribute", "admin", { attribute_id: code.id });
    h.clock.advance(60_000);
    const header = async (asOf?: Date) =>
      cells(
        fileFrom(
          await h.run<Answer>("export-records", "admin", {
            object_id: crate.id,
            project_id: h.organization.projectId,
            columns: [`attribute:${code.id}`],
            ...(asOf ? { as_of: asOf.toISOString() } : {}),
          }),
        ).csv,
      )[0];
    expect(await header(inside)).not.toContain("Code");
    expect(await header()).toContain("Code");
  });

  it("builds a longer list in the background as its requester, one at a time, and lets only them download it", async () => {
    const big = await seats(LIST_EXPORT_SYNC_ROWS + 1);
    const asked = await h.run<Answer>("export-records", "admin", {
      object_id: big,
      project_id: h.organization.projectId,
      list_name: "All seats",
    });
    if (asked.delivery !== "background") throw new Error("Expected the background.");
    expect(asked.count).toBe(LIST_EXPORT_SYNC_ROWS + 1);
    expect(asked.export).toMatchObject({ kind: "record_list", status: "queued" });
    expect(asked.export.filename).toMatch(/-all-seats-\d{4}-\d{2}-\d{2}\.csv$/);
    // Read as the list stands when it is built, which export.ready names (second review N3): a
    // seat made after the request is a row, counted there beside the request's count.
    expect(asked.export.filters).not.toHaveProperty("input.as_of");
    await seatsIn(big, 1, h.organization.projectId);
    // A deadline, should the worker never reach it (second review N5).
    const deadline = await h.sql("system", (tx) =>
      one<{ run_at: Date }>(
        tx,
        sql`SELECT run_at FROM jobs WHERE kind = 'export-deadline' AND payload->>'export_id' = ${asked.export.id}`,
      ),
    );
    expect(deadline?.run_at.getTime()).toBe(h.clock.now().getTime() + LIST_EXPORT_DEADLINE_MS);
    expect((await auditOf("records.exported")).at(-1)?.detail).toMatchObject({
      delivery: "background",
      count: LIST_EXPORT_SYNC_ROWS + 1,
    });
    // One at a time per person.
    await expect(
      h.run("export-records", "admin", { object_id: big, project_id: h.organization.projectId }),
    ).rejects.toSatisfy(refusedWith("export-in-progress"));
    await h.drain();
    const ready = await h.run<{ status: string; filename: string; counts: Record<string, number> }>(
      "get-export",
      "admin",
      { export_id: asked.export.id },
    );
    expect(ready).toMatchObject({
      status: "ready",
      counts: { records: LIST_EXPORT_SYNC_ROWS + 2 },
    });
    // Its request and its end are told, so a list of exports shows it while it builds.
    expect(await toldExport(h, asked.export.id)).toEqual(["queued", "ready"]);
    const file = await fileOf(asked.export.id);
    expect(file.content_type).toBe("text/csv");
    expect(file.original_name).toBe(ready.filename);
    expect(cells(file.text)).toHaveLength(LIST_EXPORT_SYNC_ROWS + 3);
    expect((await h.auditDetails("export.ready", asked.export.id))[0]).toMatchObject({
      counts: { records: LIST_EXPORT_SYNC_ROWS + 2 },
      read_at: h.clock.now().toISOString(),
    });
    // Its requester downloads it; anyone else is told it is not theirs to open.
    expect(
      await h.run<{ download_url: string }>("download-export", "admin", {
        export_id: asked.export.id,
      }),
    ).toHaveProperty("download_url");
    await expect(
      h.run("get-export", "requester", { export_id: asked.export.id }),
    ).rejects.toSatisfy(isNotPermitted);
    await expect(
      h.run("download-export", "requester", { export_id: asked.export.id }),
    ).rejects.toSatisfy(isNotFound);
    // Told in the Inbox, with the export to download.
    const notice = await h.sql("admin", (tx) =>
      one<{ detail: Record<string, unknown> }>(
        tx,
        sql`SELECT detail FROM notifications WHERE kind = 'export_ready' AND detail->>'export_id' = ${asked.export.id}`,
      ),
    );
    expect(notice?.detail).toMatchObject({
      what: "record_list",
      // The file's count, and the request's where the list changed between (re-check R3-S2).
      said: `All seats (${(LIST_EXPORT_SYNC_ROWS + 2).toLocaleString("en-US")} seats, ${(LIST_EXPORT_SYNC_ROWS + 1).toLocaleString("en-US")} when you asked)`,
      read_at: h.clock.now().toISOString(),
    });
    // What the file was read with, which its download holds to (second review S1).
    const scope = await h.sql("system", (tx) =>
      one<{ read_scope: unknown }>(
        tx,
        sql`SELECT read_scope FROM exports WHERE id = ${asked.export.id}`,
      ),
    );
    expect(scope?.read_scope).toEqual({ project_ids: [h.organization.projectId] });
  });

  it("writes a background file to storage a page at a time, never as one buffer (second review B1)", async () => {
    const big = await seats(LIST_EXPORT_SYNC_ROWS + 1);
    const storage = h.ports.storage;
    const put = storage.put;
    const chunks: number[] = [];
    storage.put = async (key, body, type) => {
      if (body instanceof Uint8Array) return put(key, body, type);
      const counted = body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, out) {
            chunks.push(chunk.byteLength);
            out.enqueue(chunk);
          },
        }),
      );
      return put(key, counted, type);
    };
    try {
      const asked = await h.run<Answer>("export-records", "admin", {
        object_id: big,
        project_id: h.organization.projectId,
      });
      expect(asked.delivery).toBe("background");
      await h.drain();
    } finally {
      storage.put = put;
    }
    // The head, then a chunk for each page of 500.
    expect(chunks.length).toBeGreaterThanOrEqual(1 + Math.ceil((LIST_EXPORT_SYNC_ROWS + 1) / 500));
    expect(Math.max(...chunks)).toBeLessThan(chunks.reduce((n, c) => n + c, 0) / 2);
  });

  it("downloads a records export only while its requester reads the project its rows came from (second review S1)", async () => {
    const other = await h.run<{ id: string }>("create-project", "admin", { name: "Second site" });
    const member = await h.addMember("s1-reader", "Sam Reader", "Contributor");
    const memberId = await h.sql("admin", (tx) =>
      one<{ id: string }>(tx, sql`SELECT id FROM members WHERE actor_id = ${member.actor.id}`),
    );
    const contributor = await h.roleId("Contributor");
    await h.run("grant-role", "admin", {
      member_id: memberId?.id,
      role_id: contributor,
      project_id: other.id,
    });
    // A record is in its object's project: a list of a project's object asked for with no
    // project names none, yet holds that project's records.
    const object = await seatObject(other.id);
    await seatsIn(object, LIST_EXPORT_SYNC_ROWS + 1, other.id);
    const asked = await h.run<Answer>("export-records", member, { object_id: object });
    if (asked.delivery !== "background") throw new Error("Expected the background.");
    await h.drain();
    const scope = await h.sql("system", (tx) =>
      one<{ read_scope: { project_ids: string[] } }>(
        tx,
        sql`SELECT read_scope FROM exports WHERE id = ${asked.export.id}`,
      ),
    );
    expect(scope?.read_scope.project_ids).toEqual([other.id]);
    expect(await h.run("download-export", member, { export_id: asked.export.id })).toHaveProperty(
      "download_url",
    );
    // Their role on the second site is revoked: the file holds its records, so it is not theirs.
    const grants = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM role_grants WHERE member_id = ${memberId?.id} AND project_id = ${other.id} AND revoked_at IS NULL`,
      ),
    );
    for (const g of grants) await h.run("revoke-role", "admin", { role_grant_id: g.id });
    for (const op of ["download-export", "get-export"])
      await expect(h.run(op, member, { export_id: asked.export.id })).rejects.toSatisfy(
        (e: unknown) => isNotFound(e) && /no longer yours/.test(String((e as Error).message)),
      );
  });

  /** A case list's export asked for by `person` and built, as the background path records one. */
  const builtCaseExport = async (person: "requester" | "approver") => {
    const id = uuidv7();
    const actorId = h.people[person].id;
    await h.sql(person, (tx) =>
      tx.execute(
        sql`INSERT INTO exports (id, organization_id, kind, filters, as_of, status, filename, created_by_actor_id)
            VALUES (${id}, ${h.organization.organizationId}, 'case_list',
                    ${JSON.stringify({ list_name: "Cases", input: { project_id: purchase.projectId, sort: "created", direction: "asc", group: "none", limit: 50 } })}::jsonb,
                    now(), 'queued', 'cases.csv', ${actorId})`,
      ),
    );
    await h.sql("system", (tx) =>
      assembleExport.enqueue(
        tx,
        { organizationId: h.organization.organizationId, actorId, now: h.clock.now() },
        { export_id: id },
      ),
    );
    await h.drain();
    return id;
  };
  const noLongerYours = (e: unknown) =>
    isNotFound(e) && /no longer yours/.test(String((e as Error).message));

  it("refuses the download once its requester no longer reads every case of the project (re-check R3-N5)", async () => {
    const id = await builtCaseExport("approver");
    const scope = await h.sql("system", (tx) =>
      one<{ read_scope: unknown }>(tx, sql`SELECT read_scope FROM exports WHERE id = ${id}`),
    );
    expect(scope?.read_scope).toEqual({ project_ids: [purchase.projectId], all_cases: true });
    expect(await h.run("download-export", "approver", { export_id: id })).toHaveProperty(
      "download_url",
    );
    // Narrowed to their own cases: a Requester in the project and nothing more, then given back
    // the grants they held, which the tests after this one rely on.
    const held = await h.sql("admin", (tx) =>
      rows<{ role_id: string; project_id: string | null }>(
        tx,
        sql`SELECT g.role_id::text AS role_id, g.project_id::text AS project_id
              FROM role_grants g JOIN members m ON m.id = g.member_id
             WHERE m.actor_id = ${h.people.approver.id} AND g.revoked_at IS NULL`,
      ),
    );
    await h.revokeGrants("approver");
    await h.grantRole("approver", "Requester");
    try {
      await expect(h.run("download-export", "approver", { export_id: id })).rejects.toSatisfy(
        noLongerYours,
      );
    } finally {
      await h.revokeGrants("approver");
      for (const g of held)
        await h.run("grant-role", "admin", {
          member_id: h.people.approver.memberId,
          role_id: g.role_id,
          project_id: g.project_id,
        });
      await h.drain();
    }
  });

  it("holds a list of one's own cases to each case it holds, at download (re-check R3-N4)", async () => {
    const id = await builtCaseExport("requester");
    const scope = await h.sql("system", (tx) =>
      one<{ read_scope: { all_cases: boolean; case_ids: string[] } }>(
        tx,
        sql`SELECT read_scope FROM exports WHERE id = ${id}`,
      ),
    );
    const mine = (await listed("requester")).items.map((c) => c.id);
    expect(scope?.read_scope.all_cases).toBe(false);
    expect([...(scope?.read_scope.case_ids ?? [])].sort()).toEqual([...mine].sort());
    expect(await h.run("download-export", "requester", { export_id: id })).toHaveProperty(
      "download_url",
    );
    // A case of the file that is no longer theirs: here, one they never read.
    const theirs = (await listed("admin")).items.map((c) => c.id);
    const other = theirs.find((c) => !mine.includes(c));
    await h.sql("system", (tx) =>
      tx.execute(
        sql`UPDATE exports SET read_scope = jsonb_set(read_scope, '{case_ids}', read_scope->'case_ids' || ${JSON.stringify([other])}::jsonb) WHERE id = ${id}`,
      ),
    );
    for (const op of ["download-export", "get-export"])
      await expect(h.run(op, "requester", { export_id: id })).rejects.toSatisfy(noLongerYours);
  });

  it("holds a case list read whole to every case, and a list of one's own to the project", () => {
    const holding = (perms: Record<string, string[]>) =>
      ({ project: (id: string) => new Set(perms[id] ?? []) }) as unknown as EffectivePermissions;
    const whole = {
      filters: { input: { project_id: "p" } },
      read_scope: { project_ids: ["p"], all_cases: true },
    };
    const reads = ["project.read", "project.export"];
    expect(readsList(holding({ p: [...reads, "project.cases.read_all"] }), whole)).toBe(true);
    // Narrowed to their own cases: a file of everyone's is no longer theirs.
    expect(readsList(holding({ p: reads }), whole)).toBe(false);
    const own = { ...whole, read_scope: { project_ids: ["p"], all_cases: false } };
    expect(readsList(holding({ p: reads }), own)).toBe(true);
    // Reading without exporting is not enough (owner, 27 October).
    expect(readsList(holding({ p: ["project.read", "project.cases.read_all"] }), whole)).toBe(
      false,
    );
    // Before it is built, the project its list names.
    expect(readsList(holding({}), { filters: whole.filters, read_scope: null })).toBe(false);
  });

  it("fails a list export the worker never reached by its deadline, saying so (second review N5)", async () => {
    const id = uuidv7();
    await h.sql("requester", (tx) =>
      tx.execute(
        sql`INSERT INTO exports (id, organization_id, kind, filters, as_of, status, created_by_actor_id)
            VALUES (${id}, ${h.organization.organizationId}, 'case_list',
                    ${JSON.stringify({ list_name: "Cases", input: { project_id: purchase.projectId } })}::jsonb,
                    now(), 'queued', ${h.people.requester.id})`,
      ),
    );
    await h.sql("system", (tx) =>
      exportDeadline.enqueue(
        tx,
        {
          organizationId: h.organization.organizationId,
          actorId: h.people.requester.id,
          now: h.clock.now(),
        },
        { export_id: id },
      ),
    );
    await h.drain();
    const row = await h.sql("system", (tx) =>
      one<{ status: string; failure_reason: string }>(
        tx,
        sql`SELECT status, failure_reason FROM exports WHERE id = ${id}`,
      ),
    );
    expect(row).toEqual({
      status: "failed",
      failure_reason: "It was not built within two hours. Export the list again.",
    });
  });

  it("builds a selection past the threshold in the background (second review N9)", async () => {
    const object = await seatObject();
    const ids = await seatsIn(object, LIST_EXPORT_SYNC_ROWS + 1);
    await seatsIn(object, 5);
    const asked = await h.run<Answer>("export-records", "approver", {
      object_id: object,
      project_id: h.organization.projectId,
      record_ids: ids,
    });
    if (asked.delivery !== "background") throw new Error("Expected the background.");
    expect(asked.count).toBe(LIST_EXPORT_SYNC_ROWS + 1);
    await h.drain();
    expect(cells((await fileOf(asked.export.id)).text)).toHaveLength(LIST_EXPORT_SYNC_ROWS + 2);
  });

  it("builds in the background the same file it answers at once, as the requester reads it", async () => {
    const at = new Date("2030-01-01").toISOString();
    const input = { project_id: purchase.projectId, columns: [vendorKey, amountKey], as_of: at };
    const atOnce = fileFrom(await exportCases("requester", input));
    // The same list asked for as an export, as the background path records one.
    const id = uuidv7();
    await h.sql("requester", (tx) =>
      tx.execute(
        sql`INSERT INTO exports (id, organization_id, kind, filters, as_of, status, filename, created_by_actor_id)
            VALUES (${id}, ${h.organization.organizationId}, 'case_list',
                    ${JSON.stringify({ list_name: "Cases", input: { ...input, sort: "created", direction: "asc", group: "none", limit: 50 } })}::jsonb,
                    now(), 'queued', 'cases.csv', ${h.people.requester.id})`,
      ),
    );
    await h.sql("system", (tx) =>
      assembleExport.enqueue(
        tx,
        {
          organizationId: h.organization.organizationId,
          actorId: h.people.requester.id,
          now: h.clock.now(),
        },
        { export_id: id },
      ),
    );
    await h.drain();
    expect((await fileOf(id)).text).toBe(atOnce.csv);
    expect(cells(atOnce.csv).some((r) => r[1] === "Admin chairs")).toBe(false);
  });

  it("fails a background export whose requester no longer reads where it was made, and refuses the download", async () => {
    const id = uuidv7();
    const other = await h.run<{ id: string }>("create-project", "admin", { name: "Hidden" });
    await h.sql("requester", (tx) =>
      tx.execute(
        sql`INSERT INTO exports (id, organization_id, kind, filters, as_of, status, created_by_actor_id)
            VALUES (${id}, ${h.organization.organizationId}, 'case_list',
                    ${JSON.stringify({ list_name: "Cases", input: { project_id: other.id } })}::jsonb,
                    now(), 'queued', ${h.people.requester.id})`,
      ),
    );
    await h.sql("system", (tx) =>
      assembleExport.enqueue(
        tx,
        {
          organizationId: h.organization.organizationId,
          actorId: h.people.requester.id,
          now: h.clock.now(),
        },
        { export_id: id },
      ),
    );
    await h.drain();
    const row = await h.sql("system", (tx) =>
      one<{ status: string }>(tx, sql`SELECT status FROM exports WHERE id = ${id}`),
    );
    expect(row?.status).toBe("failed");
    await expect(h.run("download-export", "requester", { export_id: id })).rejects.toSatisfy(
      isNotFound,
    );
  });

  it("refuses a list past the ceiling before recording anything, and finds no project the reader cannot read", async () => {
    expect(LIST_EXPORT_ROWS_MAX).toBeGreaterThan(LIST_EXPORT_SYNC_ROWS);
    const before = (await auditOf("cases.exported")).length;
    await expect(
      h.run("export-cases", "admin", {
        project_id: purchase.projectId,
        case_ids: Array.from({ length: LIST_EXPORT_PICKED_MAX + 1 }, () => uuidv7()),
      }),
    ).rejects.toSatisfy(
      (e: unknown) =>
        isServiceError(e) &&
        e.status === 400 &&
        JSON.stringify(e).includes(
          "Pick at most 50,000 cases to export, or export the whole list.",
        ),
    );
    expect((await auditOf("cases.exported")).length).toBe(before);
    // Past the most rows an export holds, a whole list of cases or records, lowered to one here.
    const seated = await seats(2);
    exportLimits.rows = 1;
    try {
      await expect(exportCases("admin")).rejects.toSatisfy(refusedWith("export-too-large"));
      await expect(
        h.run("export-records", "admin", {
          object_id: seated,
          project_id: h.organization.projectId,
        }),
      ).rejects.toSatisfy(refusedWith("export-too-large"));
    } finally {
      exportLimits.rows = LIST_EXPORT_ROWS_MAX;
    }
    expect((await auditOf("cases.exported")).length).toBe(before);
    const elsewhere = await h.run<{ id: string }>("create-project", "admin", { name: "Elsewhere" });
    await expect(
      h.run("export-cases", "requester", { project_id: elsewhere.id }),
    ).rejects.toSatisfy(isNotFound);
  });

  it("builds one list of cases at a time per person in the background", async () => {
    exportLimits.syncRows = 1;
    try {
      expect((await exportCases("admin")).delivery).toBe("background");
      await expect(exportCases("admin")).rejects.toSatisfy(refusedWith("export-in-progress"));
    } finally {
      exportLimits.syncRows = LIST_EXPORT_SYNC_ROWS;
    }
    await h.drain();
  });

  it("is refused to an emailed link, and slowed past its rate", async () => {
    await expect(
      h.run("export-cases", h.caller("requester", { magicLink: { id: uuidv7() } }), {
        project_id: purchase.projectId,
      }),
    ).rejects.toSatisfy(isNotPermitted);
    // In a window of its own, one real export counts one and the rest of the minute's are counted
    // as each export counts them (the window itself is the limiter's test), so the next is slowed
    // only if the real one counted: a loop of real exports, each reading the list and building its
    // file, took past the 30 s budget under load.
    h.clock.advance(60_000);
    await h.run("export-cases", "reviewer", { project_id: purchase.projectId, q: "lamps" });
    for (let i = 1; i < LIST_EXPORTS_PER_MINUTE; i++)
      limitListExports({ actor: h.people.reviewer, now: h.clock.now() });
    await expect(
      h.run("export-cases", "reviewer", { project_id: purchase.projectId, q: "lamps" }),
    ).rejects.toSatisfy((e: unknown) => isServiceError(e, "too_many_requests") && e.status === 429);
  });

  it("keeps no file for a replay of its key, which runs the export again", async () => {
    const key = uuidv7();
    const first = await h.runFull<Answer>(
      "export-cases",
      "admin",
      { project_id: purchase.projectId, q: "lamps" },
      { idempotencyKey: key },
    );
    const kept = await h.sql("admin", (tx) =>
      one<{ response: unknown }>(tx, sql`SELECT response FROM idempotency_keys WHERE key = ${key}`),
    );
    expect(JSON.stringify(kept?.response)).not.toContain("Desk lamps");
    const again = await h.runFull<Answer>(
      "export-cases",
      "admin",
      { project_id: purchase.projectId, q: "lamps" },
      { idempotencyKey: key },
    );
    expect(again.replayed).toBe(false);
    expect(fileFrom(again.body).csv).toBe(fileFrom(first.body).csv);
  });
});

/** The statuses of `export.changed` about an export that the administrator reads, in order. */
const toldExport = (h: Harness, id: string) =>
  h
    .sql("admin", (tx) =>
      rows<{ status: string }>(
        tx,
        sql`SELECT payload->>'status' AS status FROM events
             WHERE type = 'export.changed' AND subject_id = ${id} ORDER BY sequence`,
      ),
    )
    .then((found) => found.map((e) => e.status));
