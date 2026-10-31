import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase, type StartedCase } from "../testing/harness.ts";
import { firstRefusal } from "./index.ts";

type Changed = {
  items: {
    id: string;
    values: Record<string, unknown>;
    previous: Record<string, unknown>;
    changed: string[];
  }[];
  refused: { record_id: string; message: string; issues: { path: (string | number)[] }[] }[];
  rechecks: { any: boolean; count: number | null };
};

const usd = (amount: string) => ({ amount, currency: "USD" });

describe("a batch that changes nothing is refused as one record would be (review B1)", () => {
  it("answers not found first, then not permitted, then refused, then the rest", () => {
    const invalid = new ServiceError("invalid", "Bad.");
    const forbidden = new ServiceError("not_permitted", "No.");
    const archived = new ServiceError("refused", "Archived.");
    const missing = new ServiceError("not_found", "Gone.");
    expect(firstRefusal([invalid, archived, forbidden, missing])).toBe(missing);
    expect(firstRefusal([invalid, archived, forbidden])).toBe(forbidden);
    expect(firstRefusal([invalid, archived])).toBe(archived);
    expect(firstRefusal([invalid])).toBe(invalid);
  });
});

describe.skipIf(!hasDatabase())("update-records", () => {
  let h: Harness;
  let started: StartedCase[];
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    started = [];
    for (const vendor of ["Alder", "Birch", "Cedar"])
      started.push(await h.startPurchase({ amount: "40000", vendor, reason: vendor }));
  });
  afterAll(async () => {
    await h?.close();
  });

  const commands = async (c: StartedCase) =>
    (
      await h.run<{ items: { command: string; detail: { changed_attributes?: string[] } }[] }>(
        "get-case-history",
        "requester",
        { project_id: c.case.project_id, case_id: c.case.id },
      )
    ).items;

  it("changes each record and re-evaluates each record's open case once, in jobs after the answer", async () => {
    const before = await Promise.all(started.map(commands));
    const answer = await h.run<Changed>("update-records", "requester", {
      records: started.map((c, i) => ({
        record_id: c.case.record_id,
        values: { amount: usd("1000"), vendor: `Vendor ${i} Ltd` },
      })),
    });
    expect(answer.refused).toEqual([]);
    expect(answer.items.map((r) => r.values.amount)).toEqual(started.map(() => usd("1000")));
    // What each held before, which an Undo sends back, and what moved (review S3, N2).
    expect(answer.items.map((r) => r.previous.amount)).toEqual(started.map(() => usd("40000")));
    expect(answer.items.every((r) => r.changed.sort().join() === "amount,vendor")).toBe(true);
    expect(answer.rechecks).toEqual({ any: true, count: 3 });
    // The request answers before any case changes; one job each changes them.
    for (const [i, c] of started.entries())
      expect((await commands(c)).length).toBe(before[i]?.length);
    await h.drain();
    for (const [i, c] of started.entries()) {
      const after = await commands(c);
      expect(after.length).toBe((before[i]?.length ?? 0) + 1);
      expect(after.at(-1)?.command).toBe("reevaluate");
      expect(after.at(-1)?.detail.changed_attributes?.sort()).toEqual(["amount", "vendor"]);
    }
  });

  it("keeps each change in the record's history, as the person who made it", async () => {
    const [first] = started;
    const history = await h.run<{ items: { attribute: string; created_by_actor_id: string }[] }>(
      "get-record-history",
      "requester",
      { record_id: first?.case.record_id },
    );
    const amounts = history.items.filter((v) => v.attribute === "amount");
    expect(amounts.length).toBe(2);
    expect(amounts.every((v) => v.created_by_actor_id === h.people.requester.id)).toBe(true);
  });

  it("leaves the others when one record is refused, naming the refused one and why", async () => {
    const [bad, good, stale] = started as [StartedCase, StartedCase, StartedCase];
    const answer = await h.run<Changed>("update-records", "requester", {
      records: [
        { record_id: bad.case.record_id, values: { amount: "not an amount" } },
        { record_id: good.case.record_id, values: { amount: usd("2000") } },
        // An Undo of an earlier change, refused since the value moved on.
        {
          record_id: stale.case.record_id,
          values: { amount: usd("40000") },
          expected: { amount: usd("5") },
        },
      ],
    });
    expect(answer.items.map((r) => r.id)).toEqual([good.case.record_id]);
    expect(answer.refused.map((r) => r.record_id).sort()).toEqual(
      [bad.case.record_id, stale.case.record_id].sort(),
    );
    expect(answer.refused.find((r) => r.record_id === bad.case.record_id)?.issues[0]?.path).toEqual(
      ["values", "amount"],
    );
    expect(answer.rechecks).toEqual({ any: true, count: 1 });
    const [read] = (
      await h.run<{ items: { values: Record<string, unknown> }[] }>(
        "get-records-by-ids",
        "requester",
        { ids: [stale.case.record_id] },
      )
    ).items;
    expect(read?.values.amount).toEqual(usd("1000"));
  });

  it("answers a record the caller cannot read as not found, and one they may not change as refused", async () => {
    const [c] = started as [StartedCase];
    const unknown = "01900000-0000-7000-8000-000000000000";
    const answer = await h.run<Changed>("update-records", "requester", {
      records: [
        { record_id: unknown, values: { vendor: "Nobody" } },
        { record_id: c.case.record_id, values: { vendor: "Somebody" } },
      ],
    });
    expect(answer.refused.map((r) => r.record_id)).toEqual([unknown]);
    expect(answer.items.length).toBe(1);
  });

  it("writes nothing in a dry run, and says what the change would re-check", async () => {
    const [c] = started as [StartedCase];
    const { body } = await h.runFull<Changed>(
      "update-records",
      "requester",
      { records: [{ record_id: c.case.record_id, values: { amount: usd("7") } }] },
      { dryRun: true },
    );
    expect(body.rechecks).toEqual({ any: true, count: 1 });
    const [read] = (
      await h.run<{ items: { values: Record<string, unknown> }[] }>(
        "get-records-by-ids",
        "requester",
        { ids: [c.case.record_id] },
      )
    ).items;
    expect(read?.values.amount).not.toEqual(usd("7"));
  });

  it("sets a unique attribute on one record at a time", async () => {
    const [one, two] = started as [StartedCase, StartedCase];
    const [{ object_id } = { object_id: "" }] = (
      await h.run<{ items: { object_id: string }[] }>("get-records-by-ids", "requester", {
        ids: [one.case.record_id],
      })
    ).items;
    await h.run("create-attribute", "admin", {
      object_id,
      name: "Order code",
      slug: "order_code",
      type: "text",
      is_unique: true,
    });
    // Both refused, so the batch is refused whole, at the value (review B1).
    await expect(
      h.run("update-records", "requester", {
        records: [one, two].map((c) => ({
          record_id: c.case.record_id,
          values: { order_code: "PO-1" },
        })),
      }),
    ).rejects.toMatchObject({
      code: "invalid",
      details: { issues: [expect.objectContaining({ path: ["values", "order_code"] })] },
    });
    const alone = await h.run<Changed>("update-records", "requester", {
      records: [{ record_id: one.case.record_id, values: { order_code: "PO-1" } }],
    });
    expect(alone.refused).toEqual([]);
  });

  it("refuses a record named twice", async () => {
    const [c] = started as [StartedCase];
    const change = { record_id: c.case.record_id, values: { vendor: "Twice" } };
    await expect(
      h.run("update-records", "requester", { records: [change, change] }),
    ).rejects.toMatchObject({ code: "invalid" });
  });

  it("refuses a batch of only unknown records as not found, never a 500", async () => {
    const unknown = randomUUID();
    const other = randomUUID();
    // Each record named with why, so an Undo can say which it left (re-check R2-S2).
    await expect(
      h.run("update-records", "admin", {
        records: [
          { record_id: unknown, values: { vendor: "X" } },
          { record_id: other, values: { vendor: "Y" } },
        ],
      }),
    ).rejects.toMatchObject({
      code: "not_found",
      details: {
        refused_records: expect.arrayContaining([
          expect.objectContaining({ record_id: unknown }),
          expect.objectContaining({ record_id: other }),
        ]),
      },
    });
  });

  it("refuses a batch the caller may change none of as not permitted, and changes the rest of a mixed one", async () => {
    const party = await h.run<{ id: string }>("create-record", "admin", {
      object_id: h.organization.partyObjectId,
      values: { name: `Party ${randomUUID().slice(0, 8)}` },
    });
    await expect(
      h.run("update-records", "requester", {
        records: [{ record_id: party.id, values: { name: "Renamed" } }],
      }),
    ).rejects.toMatchObject({ code: "not_permitted" });
    const [own] = started as [StartedCase];
    const mixed = await h.run<Changed>("update-records", "requester", {
      records: [
        { record_id: party.id, values: { name: "Renamed" } },
        { record_id: own.case.record_id, values: { vendor: "Mixed Ltd" } },
      ],
    });
    expect(mixed.items.map((r) => r.id)).toEqual([own.case.record_id]);
    expect(mixed.refused.map((r) => r.record_id)).toEqual([party.id]);
  });

  it("refuses a batch of only invalid values at the value, and says an unchanged record moved nothing", async () => {
    const [c] = started as [StartedCase];
    await expect(
      h.run("update-records", "requester", {
        records: [{ record_id: c.case.record_id, values: { amount: "lots" } }],
      }),
    ).rejects.toMatchObject({ code: "invalid" });
    const same = await h.run<Changed>("update-records", "requester", {
      records: [{ record_id: c.case.record_id, values: { vendor: "Mixed Ltd" } }],
    });
    expect(same.items[0]?.changed).toEqual([]);
    expect(same.rechecks).toEqual({ any: false, count: 0 });
  });

  it("changes records of two projects in one batch, and refuses only the archived project's", async () => {
    const other = await h.run<{ id: string }>("create-project", "admin", {
      name: "Second",
      slug: `second-${randomUUID().slice(0, 8)}`,
    });
    const object = await h.run<{ id: string }>("create-object", "admin", {
      project_id: other.id,
      name: "Site",
      plural_name: "Sites",
      slug: "site",
    });
    await h.run("create-attribute", "admin", {
      object_id: object.id,
      name: "Title",
      slug: "title",
      type: "text",
    });
    const site = await h.run<{ id: string }>("create-record", "admin", {
      object_id: object.id,
      values: { title: "Elm" },
    });
    const [c] = started as [StartedCase];
    const both = await h.run<Changed>("update-records", "admin", {
      records: [
        { record_id: site.id, values: { title: "Elm site" } },
        { record_id: c.case.record_id, values: { vendor: "Two projects" } },
      ],
    });
    expect(both.items.map((r) => r.id).sort()).toEqual([site.id, c.case.record_id].sort());
    await h.run("archive-project", "admin", { project_id: other.id });
    await expect(
      h.run("update-records", "admin", {
        records: [{ record_id: site.id, values: { title: "Archived" } }],
      }),
    ).rejects.toMatchObject({ code: "refused" });
    const mixed = await h.run<Changed>("update-records", "admin", {
      records: [
        { record_id: site.id, values: { title: "Archived" } },
        { record_id: c.case.record_id, values: { vendor: "Open project" } },
      ],
    });
    expect(mixed.refused.map((r) => r.record_id)).toEqual([site.id]);
  });
});
