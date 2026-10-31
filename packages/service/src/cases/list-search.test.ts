import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

type Item = { id: string; number: number; title: string };
type Page = { items: Item[]; next_cursor: string | null; total: number | null };
const MINUTE = 60_000;

/**
 * The case list's search through Parties' names and its keyset-first paging (end of wave 7, eow-a
 * review S2): a Party is found by its name folded to one line, through the reference that titles a
 * case, never by a reader who cannot see it; and a list read a row at a time, as of an instant,
 * ordered with ties and grouped with empty values, is the list read whole.
 */
describe.skipIf(!hasDatabase())("case list search and paging", () => {
  let h: Harness;
  let projectId: string;
  let auditProject: string;
  let amountKey: string;
  let categoryKey: string;
  let t0: Date;
  const audits = new Map<string, number>();
  /** A purchase whose Record names a Party by a reference that does not title it. */
  let supplied: number;

  beforeAll(async () => {
    h = await createHarness();
    const purchase = await h.installPurchaseRequest();
    projectId = purchase.projectId;
    auditProject = (await h.run<{ id: string }>("create-project", "admin", { name: "Audits" })).id;
    const audit = await h.enable("single-audit-follow-up", auditProject);
    for (const name of ["Fabrikam  Ltd", "Contoso\nHoldings", "Tailspin"]) {
      const party = await h.run<{ id: string }>("create-record", "admin", {
        object_id: h.organization.partyObjectId,
        values: { name },
      });
      const started = await h.run<{ case: { number: number } }>("start-case", "admin", {
        project_id: auditProject,
        process_id: audit.process.id,
        intake_values: {
          party: { record_id: party.id },
          entity_type: { option_id: "nonprofit" },
          fiscal_year_end: "2025-12-31",
        },
      });
      audits.set(name, started.case.number);
      h.clock.advance(MINUTE);
    }
    const amounts = ["100", "100", "250", "250", "999", "100", "5000", "1"];
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const started = await h.startPurchase({
        amount: amounts[i % amounts.length] as string,
        vendor: i % 2 ? "Fabrikam" : "Other",
        item: `Item ${i % 5}`,
        by: "admin",
      });
      ids.push(started.case.id);
      h.clock.advance(MINUTE);
    }
    // A Party a purchase names by a Supplier reference beside its title, its item (review R2-6).
    await h.run("create-attribute", "admin", {
      object_id: purchase.objectId,
      name: "Supplier",
      slug: "supplier",
      type: "record_reference",
      config: { object_id: h.organization.partyObjectId },
    });
    const wingtip = await h.run<{ id: string }>("create-record", "admin", {
      object_id: h.organization.partyObjectId,
      values: { name: "Wingtip\nToys" },
    });
    const bought = await h.startPurchase({ amount: "75", item: "Kites", by: "admin" });
    await h.run("update-record", "admin", {
      record_id: bought.case.record_id,
      values: { supplier: { record_id: wingtip.id } },
    });
    supplied = bought.case.number;
    await h.drain();
    t0 = h.clock.now();
    h.clock.advance(MINUTE);
    // After the instant: two close and two more start, which the list as of it never shows.
    for (const id of ids.slice(0, 2))
      await h.run("close-case", "admin", { project_id: projectId, case_id: id, reason: "Gone." });
    for (let i = 0; i < 2; i++) await h.startPurchase({ amount: "250", by: "admin" });
    await h.drain();
    const keys = await h.sql("admin", (tx) =>
      rows<{ slug: string; id: string }>(
        tx,
        sql`SELECT a.slug, a.id FROM attributes a WHERE a.object_id = ${purchase.objectId}`,
      ),
    );
    amountKey = `attribute:${keys.find((k) => k.slug === "amount")?.id}`;
    categoryKey = `attribute:${keys.find((k) => k.slug === "category")?.id}`;
  });
  afterAll(async () => {
    await h?.close();
  });

  const found = async (who: "admin" | "requester", q: string) =>
    (await h.run<Page>("list-cases", who, { project_id: auditProject, q, limit: 50 })).items
      .map((c) => c.number)
      .sort((a, b) => a - b);

  it("finds a case by its Party's name folded to one line, as the reader can see it", async () => {
    expect(await found("admin", "contoso holdings")).toEqual([audits.get("Contoso\nHoldings")]);
    expect(await found("admin", "Fabrikam Ltd")).toEqual([audits.get("Fabrikam  Ltd")]);
    expect(await found("admin", "zzqx")).toEqual([]);
    const searched = await h.run<Page>("search-cases", "admin", { q: "Tailspin" });
    expect(searched.items.map((c) => c.number)).toEqual([audits.get("Tailspin")]);
    // The requester holds no role in the audits' project: the Party's name finds them nothing.
    expect((await h.run<Page>("search-cases", "requester", { q: "Tailspin" })).total).toBe(0);
    const parties = async (q: string) =>
      (
        await h.run<{ items: { title: string }[] }>("list-records", "admin", {
          object_id: h.organization.partyObjectId,
          q,
          limit: 50,
        })
      ).items.map((r) => r.title);
    expect(await parties("contoso holdings")).toEqual(["Contoso Holdings"]);
    // A record titled by its reference to the Party is found by the Party's name (one hop).
    const [audit] = await h.sql("admin", (tx) =>
      rows<{ object_id: string }>(
        tx,
        sql`SELECT r.object_id FROM cases c JOIN records r ON r.id = c.record_id
             WHERE c.project_id = ${auditProject} LIMIT 1`,
      ),
    );
    const titled = await h.run<{ items: { title: string }[] }>("list-records", "admin", {
      object_id: audit?.object_id,
      project_id: auditProject,
      q: "contoso holdings",
      limit: 50,
    });
    expect(titled.items.map((r) => r.title)).toEqual(["Contoso Holdings"]);
    // A term of two letters is narrowed too, and still finds the name.
    expect(await parties("ta")).toEqual(["Tailspin"]);
  });

  it("finds a case by a Party its record names without being titled by it", async () => {
    const listed = await h.run<Page>("list-cases", "admin", {
      project_id: projectId,
      q: "wingtip toys",
      limit: 50,
    });
    expect(listed.items.map((c) => c.number)).toEqual([supplied]);
    const searched = await h.run<Page>("search-cases", "admin", { q: "Wingtip Toys" });
    expect(searched.items.map((c) => c.number)).toEqual([supplied]);
    // The requester reads only their own purchases, so the Party's name finds them nothing.
    expect((await h.run<Page>("search-cases", "requester", { q: "Wingtip Toys" })).total).toBe(0);
  });

  it("reads a list a row at a time as it reads it whole, now and as of an instant", async () => {
    const orders: Record<string, unknown>[] = [
      { sort: "attribute", sort_attribute: amountKey },
      { sort: "attribute", sort_attribute: amountKey, direction: "desc" },
      { sort: "updated" },
      { sort: "created", group: "attribute", group_attribute: categoryKey },
    ];
    for (const order of orders)
      for (const asOf of [undefined, t0.toISOString()]) {
        const input = { project_id: projectId, ...order, ...(asOf ? { as_of: asOf } : {}) };
        const read = async (limit: number) =>
          (await h.runAll<Page>("list-cases", "admin", { ...input, limit })).flatMap((p) =>
            p.items.map((c) => c.number),
          );
        const whole = await read(200);
        expect(whole.length).toBe(asOf ? 13 : 15);
        expect(await read(1)).toEqual(whole);
      }
  }, 120_000);
});
