import { uuidv7 } from "@ofrecord/db/ids";
import type { CaseListItem } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

type Found = { items: CaseListItem[]; total: number };

/**
 * `search-cases` (docs/api-surface.md): one ranked answer over every Project the caller can read,
 * which the command palette and the search page read.
 */
describe.skipIf(!hasDatabase())("search-cases", () => {
  let h: Harness;
  let projectId: string;
  let elsewhere: string;
  const mark = `Zs${uuidv7().slice(-6)}`;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    h = await createHarness();
    projectId = (await h.installPurchaseRequest()).projectId;
    elsewhere = (await h.run<{ id: string }>("create-project", "admin", { name: "Elsewhere" })).id;
    const enabled = await h.enable("purchase-request", elsewhere);
    const start = async (key: string, vendor: string, where: "here" | "elsewhere") => {
      const body = { amount: { amount: "10", currency: "USD" }, vendor, reason: "Because" };
      const started =
        where === "here"
          ? await h.startPurchase({ amount: "10", vendor, by: "admin" })
          : await h.run<{ case: { id: string } }>("start-case", "admin", {
              project_id: elsewhere,
              process_id: enabled.process.id,
              intake_values: body,
            });
      ids[key] = started.case.id;
    };
    // Started oldest first: the ranking, not the order of creation, decides the answer.
    await start("holds", `Northwind ${mark} Supply`, "here");
    await start("anyOrder", `Supply ${mark.toLowerCase()} Tailspin`, "here");
    await start("starts", `${mark} Fabrikam`, "elsewhere");
  });
  afterAll(async () => {
    await h.close();
  });

  const search = (person: Parameters<Harness["run"]>[1], q: string, limit?: number) =>
    h.run<Found>("search-cases", person, { q, ...(limit ? { limit } : {}) });

  it("ranks across projects: a title that starts with the text, then one that holds it", async () => {
    const found = await search("admin", mark);
    // Two titles hold the text: the one changed last leads.
    expect(found.items.map((c) => c.id)).toEqual([ids.starts, ids.anyOrder, ids.holds]);
    expect(found.total).toBe(3);
    expect(new Set(found.items.map((c) => c.project_id))).toEqual(new Set([projectId, elsewhere]));
    // The words in any order rank after the text as typed.
    const words = await search("admin", `tailspin ${mark}`);
    expect(words.items.map((c) => c.id)).toEqual([ids.anyOrder]);
  });

  it("leaves out the cases of a project the caller cannot read", async () => {
    const found = await search("requester", mark);
    expect(found.items.every((c) => c.project_id === projectId)).toBe(true);
    expect(found.items.map((c) => c.id)).not.toContain(ids.starts);
    expect(found.total).toBe(found.items.length);
  });

  it("finds a case by its number in every project, and keeps the count past the limit", async () => {
    const found = await search("admin", "1");
    expect(found.items.length).toBeGreaterThanOrEqual(2);
    expect(found.items.every((c) => c.number === 1)).toBe(true);
    const one = await search("admin", mark, 1);
    expect(one.items).toHaveLength(1);
    expect(one.total).toBe(3);
  });

  it("refuses an empty search and a wildcard finds itself only", async () => {
    await expect(search("admin", "")).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    expect((await search("admin", "%")).total).toBe(0);
  });
});
