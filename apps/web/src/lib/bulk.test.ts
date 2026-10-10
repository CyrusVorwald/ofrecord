import type { CaseDetail } from "@ofrecord/schemas";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { caseDetail, commandResult, failure, json, PROJECT_ID } from "../testing/fixtures";
import {
  bulkSentence,
  type DecideItem,
  type DecideStatus,
  eachLimited,
  newestOf,
  sendDecisions,
  settleAll,
  sortRows,
} from "./bulk";
import { keys } from "./keys";
import { replicaOf } from "./replica";

let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  queryClient.clear();
});

const caseId = (n: number) => `0190a000-0000-7000-8000-0000000c0${String(n).padStart(3, "0")}`;
const detailOf = (n: number, version = 4): CaseDetail => {
  const base = caseDetail({ version });
  return { ...base, case: { ...base.case, id: caseId(n), number: n } };
};
const item = (n: number): DecideItem => ({
  id: `row-${n}`,
  projectId: PROJECT_ID,
  caseId: caseId(n),
  body: { requirement_id: "approval", outcome: "Approve" },
  expectedVersion: 3,
});

/** Answers each request by the case its path names; records each body and key. */
function serve(answer: (n: number) => Response | Promise<Response>) {
  const sent: { n: number; body: Record<string, unknown>; key: string | undefined }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const n = Number(/cases\/0190a000-0000-7000-8000-0000000c0(\d+)\//.exec(url)?.[1]);
    sent.push({
      n,
      body: JSON.parse(String(init.body)),
      key: (init.headers as Record<string, string>)["idempotency-key"],
    });
    return answer(n);
  });
  vi.stubGlobal("fetch", fetch);
  return sent;
}

describe("eachLimited", () => {
  it("runs at most `limit` at once and gives every result in the items' order", async () => {
    let running = 0;
    let most = 0;
    const results = await eachLimited([5, 1, 4, 2, 3], 2, async (n) => {
      running++;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, n));
      running--;
      if (n === 4) throw new Error("four");
      return n * 10;
    });
    expect(most).toBe(2);
    expect(results.map((r) => (r.status === "fulfilled" ? r.value : "refused"))).toEqual([
      50,
      10,
      "refused",
      20,
      30,
    ]);
  });
});

describe("sendDecisions", () => {
  it("sends one decision per case, each with its own key and version, three at a time", async () => {
    let running = 0;
    let most = 0;
    const sent = serve(async (n) => {
      running++;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return json(200, commandResult(detailOf(n)));
    });
    const items = [1, 2, 3, 4, 5].map(item);
    const final = await sendDecisions(queryClient, items, () => {});
    expect(sent).toHaveLength(5);
    expect(most).toBe(3);
    expect(new Set(sent.map((s) => s.key)).size).toBe(5);
    expect(sent.every((s) => s.body.expected_version === 3 && s.body.outcome === "Approve")).toBe(
      true,
    );
    expect([...final.values()].every((s) => s.state === "done")).toBe(true);
    // Each confirmed answer is held as a single command's is.
    expect(queryClient.getQueryData(keys.caseDetail(caseId(2)))).toMatchObject({
      case: { id: caseId(2), version: 4 },
    });
  });

  it("says each case's answer as it comes, and a conflict with what changed, never sent again", async () => {
    const changes = ["Sam Lee chose Return on Budget review."];
    const sent = serve((n) =>
      n === 2
        ? json(
            409,
            failure("conflict", "The case changed since you last saw it.", {
              current: detailOf(2, 9),
              changes,
            }),
          )
        : json(200, commandResult(detailOf(n))),
    );
    const heard: [string, DecideStatus["state"]][] = [];
    const final = await sendDecisions(queryClient, [1, 2, 3].map(item), (id, status) =>
      heard.push([id, status.state]),
    );
    expect(sent.filter((s) => s.n === 2)).toHaveLength(1);
    expect(final.get("row-2")).toEqual({
      state: "refused",
      message: "The case changed since you last saw it.",
      changes,
      conflict: true,
    });
    expect(final.get("row-1")?.state).toBe("done");
    expect(final.get("row-3")?.state).toBe("done");
    // The case as it now stands is what the page shows next.
    expect(queryClient.getQueryData(keys.caseDetail(caseId(2)))).toMatchObject({
      case: { version: 9 },
    });
    expect(heard.filter(([id]) => id === "row-1").map(([, state]) => state)).toEqual([
      "waiting",
      "sending",
      "sent",
      "done",
    ]);
  });

  it("reads the lists and counts again once for all the cases, not once each", async () => {
    serve((n) => json(200, commandResult(detailOf(n))));
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    await sendDecisions(queryClient, [1, 2, 3, 4].map(item), () => {});
    const readsOf = (key: readonly unknown[]) =>
      invalidate.mock.calls.filter(
        ([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(key),
      ).length;
    expect(readsOf(keys.lists("assignments"))).toBe(1);
    expect(readsOf(keys.waitingCount())).toBe(1);
    expect(readsOf(keys.lists("cases", { project_id: PROJECT_ID }))).toBe(1);
  });
});

describe("settleAll", () => {
  it("waits once, for the newest change of them all, and reads again only what did not arrive", async () => {
    const { sync } = replicaOf(queryClient);
    const settle = vi.spyOn(sync, "settle").mockResolvedValue(true);
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    await settleAll(queryClient, ["9", undefined, "12", "10"], {
      invalidates: [keys.waitingCount()],
      unechoed: [keys.lists("assignments")],
    });
    expect(settle).toHaveBeenCalledOnce();
    expect(settle.mock.calls[0]?.[0]).toBe("12");
    expect(invalidate).toHaveBeenCalledOnce();
    settle.mockResolvedValue(false);
    await settleAll(queryClient, ["13"], {
      invalidates: [keys.waitingCount()],
      unechoed: [keys.lists("assignments")],
    });
    expect(invalidate).toHaveBeenCalledTimes(3);
  });

  it("knows the newest position by number, not by text", () => {
    expect(newestOf(["9", "10", undefined])).toBe("10");
    expect(newestOf([undefined])).toBeUndefined();
  });
});

describe("what a bulk action says", () => {
  const verbs = { done: "Snoozed", failed: "snoozed" };
  const skipped = (n: number) => ({
    id: `row-${n}`,
    caseNumber: n,
    reason: `Case ${n} is overdue, so it stays in your work.`,
  });

  it("counts the cases changed and says why each other could not be", () => {
    expect(bulkSentence(verbs, 7, [skipped(12)])).toBe(
      "Snoozed 7 cases. 1 could not be snoozed: Case 12 is overdue, so it stays in your work.",
    );
    expect(bulkSentence(verbs, 1, [])).toBe("Snoozed 1 case.");
    expect(bulkSentence(verbs, 0, [12, 13, 14].map(skipped))).toBe(
      "3 could not be snoozed: Case 12 is overdue, so it stays in your work. Case 13 is overdue, so it stays in your work. And 1 more.",
    );
  });

  it("sorts the rows an action applies to from those it leaves, each with why", () => {
    const rows = [1, 2, 3].map((n) => ({ id: `row-${n}`, n }));
    const sorted = sortRows(
      rows,
      (row) => row.n,
      (row) => (row.n === 2 ? "Case 2 is overdue." : undefined),
    );
    expect(sorted.ok.map((row) => row.n)).toEqual([1, 3]);
    expect(sorted.skipped).toEqual([{ id: "row-2", caseNumber: 2, reason: "Case 2 is overdue." }]);
  });
});
