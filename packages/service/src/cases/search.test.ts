import { uuidv7 } from "@ofrecord/db/ids";
import type { CaseListItem } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

type Found = { items: CaseListItem[]; total: number };

/**
 * `search-cases` (docs/api-surface.md): one ranked answer over every open Project of the
 * Organization the caller can read, which the command palette and the search page read.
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
    const project = async (name: string) => {
      const id = (await h.run<{ id: string }>("create-project", "admin", { name })).id;
      return { id, processId: (await h.enable("purchase-request", id)).process.id };
    };
    const other = await project("Elsewhere");
    elsewhere = other.id;
    const intake = (vendor: string) => ({
      amount: { amount: "10", currency: "USD" },
      item: vendor,
      vendor,
      reason: "Because",
    });
    const startIn = async (where: { id: string; processId: string }, vendor: string) =>
      (
        await h.run<{ case: { id: string } }>("start-case", "admin", {
          project_id: where.id,
          process_id: where.processId,
          intake_values: intake(vendor),
        })
      ).case.id;
    // Started oldest first: the ranking, not the order of creation, decides the answer.
    ids.holds = (
      await h.startPurchase({ amount: "10", vendor: `Northwind ${mark} Supply`, by: "admin" })
    ).case.id;
    ids.anyOrder = (
      await h.startPurchase({
        amount: "10",
        item: `Supply ${mark.toLowerCase()} Tailspin`,
        vendor: `Supply ${mark.toLowerCase()} Tailspin`,
        by: "admin",
      })
    ).case.id;
    ids.starts = await startIn(other, `${mark} Fabrikam`);
    // The requester's own, the one case of these they may read.
    ids.own = (await h.startPurchase({ amount: "10", vendor: `Contoso ${mark}` })).case.id;
    // A case of an archived Project: read by address, never searched.
    const archived = await project("Archived");
    ids.archived = await startIn(archived, `${mark} Archived`);
    await h.run("close-case", "admin", {
      project_id: archived.id,
      case_id: ids.archived,
      reason: "Withdrawn.",
    });
    await h.run("archive-project", "admin", { project_id: archived.id });
  });
  afterAll(async () => {
    await h?.close();
  });

  const search = (person: Parameters<Harness["run"]>[1], q: string, limit?: number) =>
    h.run<Found>("search-cases", person, { q, ...(limit ? { limit } : {}) });

  it("ranks across open projects: a title that starts with the text, then one that holds it", async () => {
    const found = await search("admin", mark);
    // Three titles hold the text: the one changed last leads; the archived Project's is not searched.
    expect(found.items.map((c) => c.id)).toEqual([ids.starts, ids.own, ids.anyOrder, ids.holds]);
    expect(found.total).toBe(4);
    expect(new Set(found.items.map((c) => c.project_id))).toEqual(new Set([projectId, elsewhere]));
    // The words in any order rank after the text as typed.
    const words = await search("admin", `tailspin ${mark}`);
    expect(words.items.map((c) => c.id)).toEqual([ids.anyOrder]);
  });

  it("finds only the cases the caller can read, and counts the same", async () => {
    const found = await search("requester", mark);
    expect(found.items.map((c) => c.id)).toEqual([ids.own]);
    expect(found.total).toBe(1);
  });

  it("finds a case by its number in every project, and keeps the count past the limit", async () => {
    const found = await search("admin", "1");
    expect(found.items.length).toBeGreaterThanOrEqual(2);
    expect(found.items.every((c) => c.number === 1)).toBe(true);
    expect(new Set(found.items.map((c) => c.project_id))).toEqual(new Set([projectId, elsewhere]));
    const one = await search("admin", mark, 1);
    expect(one.items.map((c) => c.id)).toEqual([ids.starts]);
    expect(one.total).toBe(4);
  });

  it("finds a case by an open requirement's name, as the list does, counting only what the caller reads", async () => {
    // The palette, the search page and the case list share one search (wave 7, CL-7).
    const all = [ids.holds, ids.anyOrder, ids.starts, ids.own];
    const byName = await search("admin", "quote and justif");
    expect(new Set(byName.items.map((c) => c.id))).toEqual(new Set(all));
    expect(byName.total).toBe(4);
    // A case the requester cannot read neither counts nor ranks.
    const own = await search("requester", "quote and justif");
    expect(own.items.map((c) => c.id)).toEqual([ids.own]);
    expect(own.total).toBe(1);
    const listed = await h.run<Found>("list-cases", "admin", {
      project_id: projectId,
      q: "quote and justif",
    });
    expect(new Set(listed.items.map((c) => c.id))).toEqual(
      new Set([ids.holds, ids.anyOrder, ids.own]),
    );
    // A title match ranks before a match in what the case waits on.
    const mixed = await search("admin", "Northwind");
    expect(mixed.items[0]?.id).toBe(ids.holds);
  });

  it("refuses an empty search and a wildcard finds itself only", async () => {
    await expect(search("admin", "")).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
    expect((await search("admin", "%")).total).toBe(0);
  });
});
