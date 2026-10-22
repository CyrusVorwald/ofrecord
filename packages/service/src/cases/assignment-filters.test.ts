import type { AssignmentListItem, ProcessDefinition } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, failure, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * My work's filters and orders on the server (docs/api-surface.md, `list-assignments`): each filter
 * narrows the rows and the count, every order pages by cursor without skipping or repeating a row,
 * and the first page names the requirements the other filters keep.
 */
type Listed = AssignmentListItem;
type Counted = { items: Listed[]; next_cursor: string | null; total: number | null };
type Answer = Counted & { requirement_names: string[] | null };

const HOUR = 3_600_000;
const sorts = ["created", "due", "opened"] as const;
const directions = ["asc", "desc"] as const;

describe.skipIf(!hasDatabase())("list-assignments filters and orders", () => {
  let h: Harness;
  let purchaseProcess: string;
  let copyProcess: string;
  // The reviewer's work: A's budget review overdue, B's due soon and its legal review with no
  // deadline, C's budget check (another process's name for it) due later.
  const at: Record<"aBudget" | "bBudget" | "bLegal" | "cBudget", string> = {
    aBudget: "",
    bBudget: "",
    bLegal: "",
    cBudget: "",
  };

  const list = (input: Record<string, unknown> = {}) =>
    h.run<Answer>("list-assignments", "reviewer", { mine: true, ...input });
  const ids = (page: Counted) => page.items.map((row) => row.id);
  /** Every row of `input`, read `limit` at a time by cursor. */
  async function walk(input: Record<string, unknown>, limit: number) {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ ...input, limit, ...(cursor ? { cursor } : {}) });
      seen.push(...ids(page));
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    return seen;
  }

  async function submitted(amount: string, vendor: string, processId?: string) {
    const started = await h.startPurchase({ amount, vendor, ...(processId ? { processId } : {}) });
    await h.bindQuoteAndJustification(started.case.id);
    await h.decide("requester", started.case.id, "documents", "Submit");
    return started.case.id;
  }

  beforeAll(async () => {
    h = await createHarness();
    const installed = await h.installPurchaseRequest();
    purchaseProcess = installed.processId;
    const current = await h.run<{ current_version: { definition: ProcessDefinition } }>(
      "get-process",
      "admin",
      { project_id: installed.projectId, process_id: purchaseProcess },
    );
    const copy = await h.run<{ id: string }>("create-process", "admin", {
      project_id: installed.projectId,
      object_id: installed.objectId,
      name: "Small purchase",
      slug: "small-purchase",
    });
    copyProcess = copy.id;
    const definition = current.current_version.definition;
    await h.run("save-process-version", "admin", {
      project_id: installed.projectId,
      process_id: copyProcess,
      definition: {
        ...definition,
        name: "Small purchase",
        // Its rows lead with the vendor, then the next fact (INB-X2, review N5).
        keyFacts: ["vendor"],
        requirements: definition.requirements.map((r) =>
          r.id === "budget" ? { ...r, name: "Budget check" } : r,
        ),
      },
    });
    const a = await submitted("10", "Alder");
    h.clock.advance(50 * HOUR);
    const b = await submitted("30000", "Birch");
    h.clock.advance(30 * HOUR);
    const c = await submitted("10", "Cedar", copyProcess);
    const all = await list();
    const find = (caseId: string, requirement: string) =>
      all.items.find((r) => r.case_id === caseId && r.requirement_id === requirement)?.id ?? "";
    at.aBudget = find(a, "budget");
    at.bBudget = find(b, "budget");
    at.bLegal = find(b, "legal");
    at.cBudget = find(c, "budget");
  });
  afterAll(() => h?.close());

  it("says each row's process", async () => {
    const all = await list();
    expect(all.items).toHaveLength(4);
    const c = all.items.find((r) => r.id === at.cBudget);
    expect(c).toMatchObject({ process_id: copyProcess, process_name: "Small purchase" });
    expect(c?.requirement_name).toBe("Budget check");
    expect(all.items.find((r) => r.id === at.aBudget)?.process_id).toBe(purchaseProcess);
  });

  it("leads each row with its process's key facts, else the first two (INB-X2)", async () => {
    const all = await list();
    const labels = (id: string) => all.items.find((r) => r.id === id)?.facts.map((f) => f.label);
    expect(labels(at.cBudget)?.[0]).toBe("Vendor");
    expect(labels(at.cBudget)).toHaveLength(2);
    expect(labels(at.aBudget)?.[0]).not.toBe("Vendor");
  });

  it("filters by deadline group as the rows' overdue and due soon say, and counts what it keeps", async () => {
    const all = await list();
    const group = (r: Listed) => (r.overdue ? "overdue" : r.due_soon ? "due_soon" : "later");
    for (const [due, expected] of [
      ["overdue", [at.aBudget]],
      ["due_soon", [at.bBudget]],
      ["later", [at.bLegal, at.cBudget]],
    ] as const) {
      const page = await list({ due });
      expect(ids(page).sort(), due).toEqual([...expected].sort());
      expect(page.total, due).toBe(expected.length);
      expect(
        all.items
          .filter((r) => group(r) === due)
          .map((r) => r.id)
          .sort(),
      ).toEqual([...expected].sort());
    }
  });

  it("filters by requirement name, by its own spec or its process's definition", async () => {
    const check = await list({ requirement_name: "Budget check" });
    expect(ids(check)).toEqual([at.cBudget]);
    expect(check.total).toBe(1);
    const review = await list({ requirement_name: "Budget review" });
    expect(ids(review).sort()).toEqual([at.aBudget, at.bBudget].sort());
    expect((await list({ requirement_name: "Nothing by this name" })).total).toBe(0);
  });

  it("filters by process and by project, alone and with the others", async () => {
    expect(ids(await list({ process_id: copyProcess }))).toEqual([at.cBudget]);
    const purchases = await list({ process_id: purchaseProcess });
    expect(purchases.total).toBe(3);
    expect(ids(await list({ process_id: purchaseProcess, due: "later" }))).toEqual([at.bLegal]);
    expect((await list({ project_id: h.organization.projectId })).total).toBe(4);
    const elsewhere = await list({ project_id: "0190a000-0000-7000-8000-000000000000" });
    expect([elsewhere.items, elsewhere.total]).toEqual([[], 0]);
  });

  it("names on the first page the requirements every other filter keeps, its own aside", async () => {
    const names = ["Budget check", "Budget review", "Legal review"];
    expect((await list()).requirement_names).toEqual(names);
    // The requirement filter keeps its own choices, so another can be chosen.
    expect((await list({ requirement_name: "Budget check" })).requirement_names).toEqual(names);
    expect((await list({ process_id: copyProcess })).requirement_names).toEqual(["Budget check"]);
    expect((await list({ due: "later" })).requirement_names).toEqual([
      "Budget check",
      "Legal review",
    ]);
    const first = await list({ limit: 1 });
    expect((await list({ limit: 1, cursor: first.next_cursor })).requirement_names).toBeNull();
  });

  it("orders by deadline, soonest first and those without one last, or by when each opened, either way", async () => {
    const due = ids(await list({ sort: "due" }));
    expect(due).toEqual([at.aBudget, at.bBudget, at.cBudget, at.bLegal]);
    expect(ids(await list({ sort: "due", direction: "desc" }))).toEqual([...due].reverse());
    const opened = await list({ sort: "opened" });
    const since = opened.items.map((r) => r.since);
    expect(since).toEqual([...since].sort());
    // B's two reviews opened in one command; the id breaks the tie.
    expect(ids(opened).slice(0, 1)).toEqual([at.aBudget]);
    expect(ids(opened).at(-1)).toBe(at.cBudget);
    expect(ids(await list({ sort: "opened", direction: "desc" }))).toEqual(
      [...ids(opened)].reverse(),
    );
    const created = ids(await list({ sort: "created" }));
    expect(created).toEqual([...created].sort());
  });

  it("pages every order and direction by cursor, each row once, across every page boundary", async () => {
    for (const sort of sorts)
      for (const direction of directions) {
        const whole = ids(await list({ sort, direction }));
        expect(whole, `${sort} ${direction}`).toHaveLength(4);
        for (const limit of [1, 2, 3])
          expect(
            await walk({ sort, direction }, limit),
            `${sort} ${direction} by ${limit}`,
          ).toEqual(whole);
      }
    // A filtered list pages the same way, and only the first page counts.
    expect(await walk({ due: "later", sort: "due" }, 1)).toEqual([at.cBudget, at.bLegal]);
    const first = await list({ process_id: purchaseProcess, sort: "opened", limit: 2 });
    expect(first.total).toBe(3);
    const next = await list({
      process_id: purchaseProcess,
      sort: "opened",
      limit: 2,
      cursor: first.next_cursor,
    });
    expect([next.items.length, next.total]).toEqual([1, null]);
  });

  it("filters by whose: one naming a person, or a pool no one took (IW-4)", async () => {
    const all = await list();
    const a = all.items.find((r) => r.id === at.aBudget);
    if (!a) throw new Error("no budget review on A");
    const reassign = (ids: string[] | null) =>
      h.run("reassign", "admin", {
        project_id: a.project_id,
        case_id: a.case_id,
        requirement_id: "budget",
        assignee_actor_ids: ids,
      });
    expect((await list({ whose: "named" })).total).toBe(0);
    await reassign([h.people.reviewer.id]);
    try {
      const mine = await list({ whose: "named" });
      expect(mine.items.map((r) => [r.case_id, r.assignee_actor_id])).toEqual([
        [a.case_id, h.people.reviewer.id],
      ]);
      const shared = await list({ whose: "shared" });
      expect(ids(shared).sort()).toEqual([at.bBudget, at.bLegal, at.cBudget].sort());
      expect(shared.items.every((r) => r.assignee_actor_id === null)).toBe(true);
    } finally {
      await reassign(null);
    }
  });

  it("refuses a cursor from another order or direction", async () => {
    const opened = await list({ sort: "opened", limit: 1 });
    for (const input of [
      { sort: "opened", direction: "desc" },
      { sort: "due" },
      { sort: "created" },
    ]) {
      const refused = await failure(list({ ...input, cursor: opened.next_cursor }));
      expect(refused.code, JSON.stringify(input)).toBe("invalid");
    }
  });
});
