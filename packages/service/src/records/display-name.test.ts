import type { CaseDetail } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * A Record's display name is one rule, in SQL (quality B-6): the case title, the name `list-records`
 * answers, and its search fold white space alike, a no-break space included, on any database.
 */
describe.skipIf(!hasDatabase())("a record's display name", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("folds a no-break space as the case title, list-records and its search all read it", async () => {
    const { objectId, projectId } = await h.installPurchaseRequest();
    const { case: c } = await h.startPurchase({ amount: "100", item: "Northwind  Traders " });
    const read = await h.run<CaseDetail>("get-case", "requester", {
      project_id: projectId,
      case_id: c.id,
    });
    expect(read.title).toBe("Northwind Traders");
    const listed = (q?: string) =>
      h.run<{ items: { id: string; title: string | null }[] }>("list-records", "requester", {
        object_id: objectId,
        ...(q ? { q } : {}),
      });
    expect((await listed()).items.find((r) => r.id === c.record_id)?.title).toBe(
      "Northwind Traders",
    );
    expect((await listed("northwind traders")).items.map((r) => r.id)).toEqual([c.record_id]);
  });
});
