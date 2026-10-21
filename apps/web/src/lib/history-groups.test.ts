import { describe, expect, it } from "vitest";
import { actsOf, listed, madeIt, type SetValue } from "./history-groups";

const value = (n: number, fields: Partial<SetValue> = {}): SetValue => ({
  id: `v${n}`,
  attribute_name: `Attribute ${n}`,
  active_from: "2026-09-01T09:00:00.000Z",
  created_by_actor_id: "avery",
  channel: "web",
  case_id: null,
  ...fields,
});

describe("acts of a record's history", () => {
  it("folds the values one person set together, through one channel, within a second", () => {
    const acts = actsOf([
      value(3, { active_from: "2026-09-01T09:00:00.900Z" }),
      value(2, { active_from: "2026-09-01T09:00:00.100Z" }),
      value(1, { attribute_name: "Attribute 2" }),
    ]);
    expect(acts).toHaveLength(1);
    expect(acts[0]?.values.map((v) => v.id)).toEqual(["v3", "v2", "v1"]);
    // Each attribute once, in the order the values came.
    expect(acts[0]?.attributes).toEqual(["Attribute 3", "Attribute 2"]);
  });

  it("starts a new act for another person, channel, case, or a later second", () => {
    const at = "2026-09-01T09:00:00.000Z";
    for (const other of [
      { created_by_actor_id: "riley" },
      { channel: "api" },
      { case_id: "case-4" },
      { active_from: "2026-09-01T09:00:02.000Z" },
    ])
      expect(actsOf([value(1, { active_from: at }), value(2, other)])).toHaveLength(2);
  });

  it("names the attributes as a sentence lists them", () => {
    expect(listed(["Amount"])).toBe("Amount");
    expect(listed(["Amount", "Category"])).toBe("Amount and Category");
    expect(listed(["Amount", "Category", "Vendor"])).toBe("Amount, Category, and Vendor");
  });

  it("knows the act that made the record: its own values within a second of when it was made", () => {
    const [act] = actsOf([value(1)]);
    if (!act) throw new Error("no act");
    expect(madeIt(act, "2026-09-01T09:00:00.400Z")).toBe(true);
    expect(madeIt(act, "2026-09-02T09:00:00.000Z")).toBe(false);
    expect(madeIt({ ...act, caseId: "case-4" }, "2026-09-01T09:00:00.000Z")).toBe(false);
  });
});
