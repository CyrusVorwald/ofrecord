import type { CaseDetail } from "@ofrecord/schemas";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { caseDetail, commandResult, failure, json, PROJECT_ID } from "../testing/fixtures";
import { caseRow } from "../testing/stories";
import {
  availability,
  bulkSentence,
  caseNumbers,
  countOf,
  type DecideItem,
  type DecideStatus,
  eachLimited,
  sendDecisions,
  sortRows,
  writeEach,
} from "./bulk";
import { keys } from "./keys";
import { hold, replicaOf } from "./replica";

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

  it("reads a refused case again, as a single command does after any answer but a network failure", async () => {
    serve((n) =>
      n === 2
        ? json(
            422,
            failure("refused", "Approval is not open.", {
              refusal: { code: "not-open", message: "Approval is not open." },
            }),
          )
        : json(200, commandResult(detailOf(n))),
    );
    for (const n of [1, 2]) queryClient.setQueryData(keys.caseDetail(caseId(n)), detailOf(n, 3));
    await sendDecisions(queryClient, [1, 2].map(item), () => {});
    expect(queryClient.getQueryState(keys.caseDetail(caseId(2)))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(keys.caseDetail(caseId(1)))?.isInvalidated).toBe(false);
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
    expect(readsOf(keys.lists("cases", { project_id: PROJECT_ID }))).toBe(1);
  });
});

describe("what a bulk action says", () => {
  const verbs = { done: "Assigned", after: " to you", failed: "assigned to you" };
  const skipped = (n: number) => ({
    id: `row-${n}`,
    caseNumber: n,
    reason: `Case ${n} is not one you may assign to yourself.`,
  });

  it("counts the cases changed and says why each other could not be", () => {
    expect(bulkSentence(verbs, 7, [skipped(12)])).toBe(
      "Assigned 7 cases to you. 1 could not be assigned to you: Case 12 is not one you may assign to yourself.",
    );
    expect(bulkSentence(verbs, 1, [])).toBe("Assigned 1 case to you.");
    expect(bulkSentence(verbs, 0, [12, 13, 14].map(skipped))).toBe(
      "3 could not be assigned to you: Case 12 is not one you may assign to yourself. Case 13 is not one you may assign to yourself. And 1 more.",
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

describe("availability, by what the act will do (RL-14)", () => {
  const rows = [33, 35, 38].map((n) => ({ id: `row-${n}`, n }));
  const sorted = (applies: number[]) =>
    sortRows(
      rows,
      (row) => row.n,
      (row) => (applies.includes(row.n) ? undefined : `You already follow Case ${row.n}.`),
    );
  const leaves = {
    some: (cases: string) => `You already follow ${cases}.`,
    all: (n: number) => `You already follow all ${n}.`,
  };

  it("names the cases it leaves together, and the count it acts on in the label", () => {
    expect(availability(sorted([33]), 3, leaves)).toEqual({
      enabled: true,
      detail: "You already follow Cases 35 and 38.",
    });
    expect(countOf(1, 3, ["case", "cases"])).toBe("1 of 3 cases");
    expect(countOf(3, 3, ["case", "cases"])).toBe("3 cases");
    expect(countOf(0, 3, ["case", "cases"])).toBe("3 cases");
  });

  it("is disabled with every case named at once when it applies to none, and with the one's own reason alone", () => {
    expect(availability(sorted([]), 3, leaves)).toEqual({
      enabled: false,
      disabledReason: "You already follow all 3.",
    });
    expect(
      availability(
        sortRows(
          [rows[0] as (typeof rows)[0]],
          (r) => r.n,
          () => "Its own.",
        ),
        1,
        leaves,
      ),
    ).toEqual({
      enabled: false,
      disabledReason: "Its own.",
    });
  });

  it("keeps the first reason where an act names none together, as My work's do", () => {
    expect(availability(sorted([33, 35]), 3)).toEqual({
      enabled: true,
      detail: "2 of 3. You already follow Case 38.",
    });
  });

  it("says cases by number, in order, three at most", () => {
    expect(caseNumbers([35])).toBe("Case 35");
    expect(caseNumbers([38, 35])).toBe("Cases 35 and 38");
    expect(caseNumbers([40, 33, 38, 35, 41])).toBe("Cases 33, 35, 38 and 2 more");
  });
});

describe("writeEach with a store edit (RL-2)", () => {
  const rowsOf = [1, 2].map((n) => caseRow(n));
  const list = keys.lists("cases", { project_id: PROJECT_ID });
  const following = (n: number) =>
    (
      replicaOf(queryClient).store.collections.case.get(caseId(n))?.data as
        | { summary: { following: boolean } }
        | undefined
    )?.summary.following;

  it("paints every row before any answer, keeps those taken, and rolls back the one refused", async () => {
    hold(
      queryClient,
      list,
      "case",
      rowsOf.map((row) => ({ id: row.id, data: row })),
      "10",
    );
    let release: () => void = () => {};
    const answered = new Promise<void>((resolve) => {
      release = resolve;
    });
    serve(async (n) => {
      await answered;
      return n === 2
        ? json(403, failure("not_permitted", "Sentinel you may not follow it."))
        : json(200, { case_id: caseId(n), following: true });
    });
    const sending = writeEach(
      queryClient,
      rowsOf,
      "follow-case",
      (r) => ({ project_id: r.project_id, case_id: r.id }),
      [list],
      {
        store: {
          model: "case",
          edit: (edits, input) =>
            edits.update(input.case_id, (row) => ({
              ...row,
              summary: { ...row.summary, following: true },
            })),
        },
      },
    );
    // Painted at the press, before any answer.
    expect([following(1), following(2)]).toEqual([true, true]);
    release();
    const sent = await sending;
    expect(sent.map((s) => s.ok)).toEqual([true, false]);
    await vi.waitFor(() => expect(following(2)).toBe(false));
  });

  it("shows another's change to a painted case once the write has settled (review S11)", async () => {
    hold(
      queryClient,
      list,
      "case",
      rowsOf.map((row) => ({ id: row.id, data: row })),
      "10",
    );
    let release: () => void = () => {};
    const answered = new Promise<void>((resolve) => {
      release = resolve;
    });
    serve(async (n) => {
      await answered;
      return json(200, { case_id: caseId(n), following: true });
    });
    const one = rowsOf[0] as (typeof rowsOf)[number];
    const sending = writeEach(
      queryClient,
      [one],
      "follow-case",
      (r) => ({ project_id: r.project_id, case_id: r.id }),
      [],
      {
        store: {
          model: "case",
          edit: (edits, input) =>
            edits.update(input.case_id, (row) => ({
              ...row,
              summary: { ...row.summary, following: true },
            })),
        },
      },
    );
    // Someone renames the case while the follow is out; its own echo comes with it.
    replicaOf(queryClient).store.apply({
      rows: [
        {
          model: "case",
          id: one.id,
          data: {
            ...one,
            title: "Renamed elsewhere",
            summary: { ...one.summary, following: true },
          },
        },
      ],
      tombstones: [],
      sync_id: "11",
    });
    release();
    await sending;
    const held = () =>
      replicaOf(queryClient).store.collections.case.get(one.id)?.data as
        | { title: string; summary: { following: boolean } }
        | undefined;
    await vi.waitFor(() => expect(held()?.title).toBe("Renamed elsewhere"));
    expect(held()?.summary.following).toBe(true);
  });
});
