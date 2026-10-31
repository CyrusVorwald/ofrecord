import type { CaseDetail } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { SPACE } from "./display-name.ts";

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
    const { case: c } = await h.startPurchase({ amount: "100", item: "Northwind\u00a0 Traders " });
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

  it("counts as white space exactly the characters JavaScript's \\s does, on this database", async () => {
    const found = await h.sql("admin", (tx) =>
      rows<{ cp: number }>(
        tx,
        sql`SELECT cp FROM generate_series(1, 65535) AS cp
             WHERE cp NOT BETWEEN 55296 AND 57343 AND chr(cp) ~ ${SPACE} ORDER BY cp`,
      ),
    );
    const js = Array.from({ length: 65535 }, (_, i) => i + 1).filter(
      (cp) => (cp < 0xd800 || cp > 0xdfff) && /\s/.test(String.fromCodePoint(cp)),
    );
    expect(found.map((r) => r.cp)).toEqual(js);
  });
});
