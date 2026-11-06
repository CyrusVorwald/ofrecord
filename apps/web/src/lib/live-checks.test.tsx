import type { Check, CheckRunView } from "@ofrecord/schemas";
import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/render-hook";
import { ApiError, apiFetch } from "./api";
import { LIVE_CHECKS_DELAY_MS, useLiveChecks } from "./live-checks";
import { createQueryClient } from "./query-client";

vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  apiFetch: vi.fn(),
}));

const check = (id: string, reads: Check["reads"], patch: Partial<Check> = {}): Check => ({
  id,
  name: `Check ${id}`,
  question: `Is ${id} right?`,
  answer: { type: "yes_no" },
  reads,
  setting: "advise",
  ...patch,
});
const vendor = check("vendor", [{ field: "vendor" }]);
const amount = check("amount", [{ document: "quote" }, { field: "reason" }], {
  answer: { type: "value", of: "amount", compare: { op: "=", with: { field: "amount" } } },
});
const run = (of: Check, sentence: string | null = `Sentinel ${of.id}.`, result = "concern") =>
  ({
    id: `run-${of.id}`,
    check_id: of.id,
    check_snapshot: of,
    requester_sentence: sentence,
    result,
  }) as CheckRunView;

/** Each request's answer, settled by the test in any order. */
let requests: {
  body: { values: Record<string, unknown> };
  key: string;
  settle: (r: unknown) => void;
  fail: (e: unknown) => void;
}[];
beforeEach(() => {
  vi.useFakeTimers();
  requests = [];
  vi.mocked(apiFetch).mockImplementation(
    (_name, input, options) =>
      new Promise((resolve, reject) => {
        requests.push({
          body: input as never,
          key: options?.idempotencyKey ?? "",
          settle: resolve as never,
          fail: reject,
        });
      }) as never,
  );
});
/** Each hook a test rendered, unmounted after it so none hears the next test's connection. */
const mounted: (() => void)[] = [];
afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
  vi.useRealTimers();
  onlineManager.setOnline(true);
});

function live() {
  const client = createQueryClient();
  const hook = renderHook(
    useLiveChecks,
    {
      projectId: "p",
      processId: "q",
      form: "purchase-request",
      checks: [vendor, amount],
      fields: ["amount", "vendor", "reason"],
    },
    (children) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  );
  mounted.push(hook.unmount);
  return hook.result;
}
type Live = ReturnType<typeof live>;
const change = (result: Live, values: Record<string, unknown>, slug: string) =>
  act(() => result.current.onChange(values, slug));
const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const answer = (i: number, runs: CheckRunView[], summary = "Sentinel summary.") =>
  act(async () => {
    requests[i]?.settle({ items: runs, summary });
    await vi.advanceTimersByTimeAsync(0);
  });
const fail = (i: number, error: unknown) =>
  act(async () => {
    requests[i]?.fail(error);
    await vi.advanceTimersByTimeAsync(0);
  });
const refused = (code: "checks-limited" | "checks-unavailable") =>
  new ApiError(422, {
    error: { code: "refused", message: `Sentinel ${code}.`, request_id: null },
    refusal: { code, message: `Sentinel ${code}.` },
  });

describe("useLiveChecks", () => {
  it("sends nothing before the delay or for a field no check reads, and one request for quick changes", async () => {
    const result = live();
    await change(result, { urgent: true }, "urgent");
    await wait(LIVE_CHECKS_DELAY_MS * 2);
    expect(requests).toEqual([]);
    await change(result, { vendor: "A" }, "vendor");
    await wait(LIVE_CHECKS_DELAY_MS - 1);
    await change(result, { vendor: "Ac" }, "vendor");
    await wait(LIVE_CHECKS_DELAY_MS - 1);
    await change(result, { vendor: "Acm" }, "vendor");
    expect(requests).toEqual([]);
    await wait(LIVE_CHECKS_DELAY_MS);
    expect(requests.map((r) => r.body.values)).toEqual([{ vendor: "Acm" }]);
    expect(requests[0]?.body).toMatchObject({
      project_id: "p",
      process_id: "q",
      form: "purchase-request",
    });
  });

  it("drops an earlier answer that arrives late, though some of its runs still hold", async () => {
    const result = live();
    const values = { vendor: "TBD", amount: { amount: "10", currency: "USD" }, reason: "A" };
    await change(result, values, "reason");
    await wait(LIVE_CHECKS_DELAY_MS);
    await change(result, { ...values, reason: "B" }, "reason");
    await wait(LIVE_CHECKS_DELAY_MS);
    await answer(1, [run(vendor, "Sentinel newer."), run(amount, "Sentinel amount.")]);
    // The vendor run of the older answer still holds its values; the sequence alone drops it.
    await answer(0, [run(vendor, "Sentinel older."), run(amount)]);
    expect(result.current.runsAt("vendor").map((r) => r.requester_sentence)).toEqual([
      "Sentinel newer.",
    ]);
    expect(result.current.runsAt("amount")).toHaveLength(1);
    expect(requests[0]?.key).not.toBe(requests[1]?.key);
  });

  it("orders failures with answers: an older failure keeps a newer answer, an older answer a newer failure", async () => {
    const result = live();
    await change(result, { vendor: "A" }, "vendor");
    await wait(LIVE_CHECKS_DELAY_MS);
    await change(result, { vendor: "B" }, "vendor");
    await wait(LIVE_CHECKS_DELAY_MS);
    await answer(1, [run(vendor)]);
    await fail(0, new Error("Sentinel network."));
    expect(result.current.list?.error).toBeNull();
    await change(result, { vendor: "C" }, "vendor");
    await wait(LIVE_CHECKS_DELAY_MS);
    await change(result, { vendor: "D" }, "vendor");
    await wait(LIVE_CHECKS_DELAY_MS);
    const limited = refused("checks-limited");
    await fail(3, limited);
    await answer(2, [run(vendor)]);
    expect(result.current.list?.error).toBe(limited);
  });

  it("drops a run whose field changed after sending, while another run of the answer shows", async () => {
    const result = live();
    const values = { vendor: "TBD", amount: { amount: "10", currency: "USD" }, reason: "R" };
    await change(result, values, "vendor");
    await wait(LIVE_CHECKS_DELAY_MS);
    await change(result, { ...values, reason: "Changed" }, "reason");
    await answer(0, [run(vendor), run(amount)]);
    expect(result.current.runsAt("vendor").map((r) => r.check_id)).toEqual(["vendor"]);
    // The value Check reads the reason, which changed, so it shows nowhere.
    expect(result.current.runsAt("amount")).toEqual([]);
    expect(result.current.runsAt("reason")).toEqual([]);
  });

  it("shows a run under the first field it reads in the form's order", async () => {
    const result = live();
    const values = { amount: { amount: "10", currency: "USD" }, reason: "R" };
    await change(result, values, "reason");
    await wait(LIVE_CHECKS_DELAY_MS);
    await answer(0, [run(amount)]);
    expect(result.current.runsAt("amount").map((r) => r.check_id)).toEqual(["amount"]);
    expect(result.current.runsAt("reason")).toEqual([]);
  });

  it("is pending at the field changed while its request is out, after 300 ms", async () => {
    const result = live();
    await change(result, { vendor: "A" }, "vendor");
    await wait(LIVE_CHECKS_DELAY_MS);
    expect(result.current.pendingAt("vendor")).toBe(false);
    await wait(300);
    expect(result.current.pendingAt("vendor")).toBe(true);
    expect(result.current.pendingAt("reason")).toBe(false);
    await answer(0, [run(vendor)]);
    expect(result.current.pendingAt("vendor")).toBe(false);
  });

  it("sends nothing offline, showing what still holds, and sends a change made offline once online", async () => {
    const result = live();
    const values = { vendor: "TBD", amount: { amount: "10", currency: "USD" }, reason: "R" };
    await change(result, values, "vendor");
    await wait(LIVE_CHECKS_DELAY_MS);
    await answer(0, [run(vendor), run(amount)]);
    act(() => onlineManager.setOnline(false));
    await change(result, { ...values, reason: "S" }, "reason");
    await change(result, { ...values, reason: "Changed" }, "reason");
    await wait(LIVE_CHECKS_DELAY_MS * 2);
    await act(async () => result.current.ask({ ...values, reason: "Changed" }));
    expect(requests).toHaveLength(1);
    expect(result.current.offline).toBe(true);
    expect(result.current.runsAt("vendor")).toHaveLength(1);
    expect(result.current.runsAt("amount")).toEqual([]);
    expect(result.current.list?.runs.map((r) => r.check_id)).toEqual(["vendor"]);
    // An ask goes through TanStack Query, which sends it a moment later.
    await act(async () => onlineManager.setOnline(true));
    expect(requests.map((r) => r.body.values)).toEqual([values, { ...values, reason: "Changed" }]);
  });

  it("stops sending and shows nothing once checks are unavailable", async () => {
    const result = live();
    await change(result, { vendor: "TBD" }, "vendor");
    await wait(LIVE_CHECKS_DELAY_MS);
    await fail(0, refused("checks-unavailable"));
    await change(result, { vendor: "Acme" }, "vendor");
    await wait(LIVE_CHECKS_DELAY_MS);
    await act(async () => result.current.ask({ vendor: "Acme" }));
    expect(requests).toHaveLength(1);
    expect(result.current.list).toBeNull();
    expect(result.current.offline).toBe(false);
  });

  it("lists from the first answer, the summary only while every run holds, and asks on intent only for a change not yet sent", async () => {
    const result = live();
    await act(async () => result.current.ask({ vendor: "TBD" }));
    expect(requests).toEqual([]);
    expect(result.current.list).toBeNull();
    await change(result, { vendor: "TBD" }, "vendor");
    await act(async () => result.current.ask({ vendor: "TBD" }));
    expect(requests).toHaveLength(1);
    await answer(0, [run(vendor), run(amount, null)], "Before you submit: 1 thing.");
    expect(result.current.list).toEqual({
      summary: "Before you submit: 1 thing.",
      runs: [run(vendor)],
      error: null,
    });
    await wait(LIVE_CHECKS_DELAY_MS);
    await act(async () => result.current.ask({ vendor: "TBD", urgent: true }));
    expect(requests).toHaveLength(1);
    // A corrected vendor: its run and the server's count no longer hold.
    await change(result, { vendor: "Acme" }, "vendor");
    expect(result.current.list).toEqual({ summary: null, runs: [], error: null });
  });

  it("shows a failure beside the list without being asked, and asks again on intent after it", async () => {
    const result = live();
    await change(result, { vendor: "TBD" }, "vendor");
    await wait(LIVE_CHECKS_DELAY_MS);
    const limited = refused("checks-limited");
    await fail(0, limited);
    expect(result.current.list?.error).toBe(limited);
    await act(async () => result.current.ask({ vendor: "TBD" }));
    expect(requests).toHaveLength(2);
  });

  it("holds a held check until a field it reads changes or the answer finds it clear", async () => {
    const result = live();
    const sent = { vendor: "TBD", reason: "R" };
    await change(result, sent, "vendor");
    expect(result.current.holds({ check_id: "vendor" }, { intake_values: sent })).toBe(true);
    expect(result.current.holds({ check_id: "unknown" }, { intake_values: sent })).toBe(true);
    await change(result, { ...sent, vendor: "Acme" }, "vendor");
    expect(result.current.holds({ check_id: "vendor" }, { intake_values: sent })).toBe(false);
    await change(result, sent, "vendor");
    await wait(LIVE_CHECKS_DELAY_MS);
    await answer(0, [run(vendor, null, "clear")]);
    expect(result.current.holds({ check_id: "vendor" }, { intake_values: sent })).toBe(false);
  });
});
