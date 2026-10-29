import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, hasDatabase, type StartedCase } from "../testing/harness.ts";

type Changed = {
  items: { id: string; values: Record<string, unknown> }[];
  refused: { record_id: string; message: string; issues: { path: (string | number)[] }[] }[];
  rechecks: { any: boolean; count: number | null };
};

const usd = (amount: string) => ({ amount, currency: "USD" });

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
      records: started.map((c) => ({
        record_id: c.case.record_id,
        values: { amount: usd("1000"), vendor: `${c.case.title} Ltd` },
      })),
    });
    expect(answer.refused).toEqual([]);
    expect(answer.items.map((r) => r.values.amount)).toEqual(started.map(() => usd("1000")));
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
    const answer = await h.run<Changed>("update-records", "requester", {
      records: [one, two].map((c) => ({
        record_id: c.case.record_id,
        values: { order_code: "PO-1" },
      })),
    });
    expect(answer.items).toEqual([]);
    expect(answer.refused.map((r) => r.issues[0]?.path)).toEqual([
      ["values", "order_code"],
      ["values", "order_code"],
    ]);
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
});
