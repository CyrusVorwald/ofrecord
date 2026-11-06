import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/render-hook";
import { ApiError, apiFetch, type Output } from "./api";
import { LIVE_CHECKS_DELAY_MS } from "./live-checks";
import { createQueryClient } from "./query-client";
import { candidateKey, useReturnAsks, useTickedAsks } from "./return-asks";
import { setSessionEnded, useSessionEnded } from "./session";

vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  apiFetch: vi.fn(),
}));

type Answer = Output<"suggest-return-asks">;
const candidate = (key: string, suggested: boolean): Answer["candidates"][number] => ({
  about: { field: key },
  label: `Label ${key}`,
  text: `Sentinel change ${key}.`,
  suggested,
  check_run_id: suggested ? `run-${key}` : null,
});
const answerOf = (...suggested: string[]): Answer => ({
  candidates: ["a", "b", "c"].map((k) => candidate(k, suggested.includes(k))),
  line: "Sentinel line.",
});

let requests: {
  body: Record<string, unknown>;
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
const mounted: (() => void)[] = [];
afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
  vi.useRealTimers();
  onlineManager.setOnline(true);
  setSessionEnded(false);
});

let own = "";
const props = {
  projectId: "p",
  caseId: "c",
  requirementId: "budget",
  returning: ["Return"],
  open: undefined as string | undefined,
  reason: "",
  enabled: true,
  kept: {
    get own() {
      return own;
    },
    setOwn: (next: string) => {
      own = next;
    },
  },
};
function asks(overrides: Partial<typeof props> = {}) {
  own = "";
  // The app's own client, so an ask meets the handler that says the session ended.
  const client = createQueryClient();
  const wrap = (children: ReactNode) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(useReturnAsks, { ...props, ...overrides }, wrap);
  mounted.push(hook.unmount);
  return hook;
}
const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const answer = (i: number, a: unknown) =>
  act(async () => {
    requests[i]?.settle(a);
    await vi.advanceTimersByTimeAsync(0);
  });

describe("useReturnAsks", () => {
  it("reads the candidates once with no reason, before any layer opens", async () => {
    const hook = asks();
    await wait(0);
    expect(requests.map((r) => r.body)).toEqual([
      { project_id: "p", case_id: "c", requirement_id: "budget", outcome: "Return" },
    ]);
    await answer(0, answerOf());
    expect(hook.result.current.rows.map((r) => r.text)).toEqual([
      "Sentinel change a.",
      "Sentinel change b.",
      "Sentinel change c.",
    ]);
    // Typing with the layer shut asks for no suggestion.
    hook.rerender({ ...props, reason: "The quote" });
    await wait(LIVE_CHECKS_DELAY_MS * 2);
    expect(requests).toHaveLength(1);
  });

  it("reads nothing where the process names no asks, or nothing returns", async () => {
    asks({ enabled: false });
    asks({ returning: [] });
    await wait(LIVE_CHECKS_DELAY_MS);
    expect(requests).toEqual([]);
  });

  it("asks for suggestions only while the layer is open and the reason is not blank, 400 ms after it last changed, a key each", async () => {
    const hook = asks({ open: "Return" });
    await answer(0, answerOf());
    hook.rerender({ ...props, open: "Return", reason: "T" });
    await wait(LIVE_CHECKS_DELAY_MS - 1);
    hook.rerender({ ...props, open: "Return", reason: "The quote" });
    await wait(LIVE_CHECKS_DELAY_MS - 1);
    expect(requests).toHaveLength(1);
    await wait(1);
    expect(requests[1]?.body).toMatchObject({ rationale: "The quote" });
    expect(requests[0]?.key).not.toBe(requests[1]?.key);
  });

  it("asks nothing again for a reason typed and brought back within 400 ms, and asks again on reopening", async () => {
    const hook = asks({ open: "Return", reason: "The quote" });
    await answer(0, answerOf());
    await wait(LIVE_CHECKS_DELAY_MS);
    expect(requests).toHaveLength(2);
    hook.rerender({ ...props, open: "Return", reason: "The quotes" });
    await wait(LIVE_CHECKS_DELAY_MS - 1);
    hook.rerender({ ...props, open: "Return", reason: "The quote" });
    await wait(LIVE_CHECKS_DELAY_MS * 2);
    expect(requests).toHaveLength(2);
    hook.rerender({ ...props, open: undefined, reason: "The quote" });
    await wait(LIVE_CHECKS_DELAY_MS);
    hook.rerender({ ...props, open: "Return", reason: "The quote" });
    await wait(LIVE_CHECKS_DELAY_MS);
    expect(requests).toHaveLength(3);
    expect(requests[2]?.body).toMatchObject({ rationale: "The quote" });
  });

  it("never ticks a suggestion: it marks its row, in the list's order, for the reviewer to tick", async () => {
    const hook = asks({ open: "Return", reason: "x" });
    await answer(0, answerOf());
    await wait(LIVE_CHECKS_DELAY_MS);
    await answer(1, answerOf("c", "a"));
    const { rows, count, line } = hook.result.current;
    expect(rows.map((r) => [r.text, r.suggested, r.ticked])).toEqual([
      ["Sentinel change a.", true, false],
      ["Sentinel change b.", false, false],
      ["Sentinel change c.", true, false],
    ]);
    expect(count).toBe(0);
    expect(line).toBe("Sentinel line.");
    expect(hook.result.current.extra("Return")).toEqual({});
  });

  it("sends the rows the reviewer ticked, a suggested one with its run, then their own lines", async () => {
    const hook = asks({ open: "Return", reason: "x" });
    await answer(0, answerOf());
    await wait(LIVE_CHECKS_DELAY_MS);
    await answer(1, answerOf("a"));
    act(() => hook.result.current.toggle(candidateKey(candidate("a", true))));
    act(() => hook.result.current.toggle(candidateKey(candidate("c", false))));
    act(() => hook.result.current.setOwn("  Sign it.  \n\n"));
    hook.rerender({ ...props, open: "Return", reason: "x" });
    expect(hook.result.current.count).toBe(3);
    expect(hook.result.current.extra("Return")).toEqual({
      asks: [
        { about: { field: "a" }, origin: "suggested", check_run_id: "run-a" },
        { about: { field: "c" }, origin: "named" },
        { about: { other: true }, origin: "named", text: "Sign it." },
      ],
    });
    expect(hook.result.current.extra("Approve")).toEqual({});
    // Ticked again, a row is untied.
    act(() => hook.result.current.toggle(candidateKey(candidate("c", false))));
    expect(hook.result.current.count).toBe(2);
    act(() => hook.result.current.clear());
  });

  it("shares the ticks with an ask made in place, by case and requirement", async () => {
    const hook = asks();
    await answer(0, answerOf());
    const client = new QueryClient();
    const elsewhere = renderHook(
      () => useTickedAsks("c", "budget"),
      undefined,
      (children) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    );
    mounted.push(elsewhere.unmount);
    act(() => elsewhere.result.current.toggle(candidateKey(candidate("b", false))));
    hook.rerender({ ...props });
    expect(hook.result.current.rows.map((r) => r.ticked)).toEqual([false, true, false]);
    expect(hook.result.current.count).toBe(1);
    act(() => hook.result.current.clear());
    expect(elsewhere.result.current.keys.size).toBe(0);
  });

  it("drops an older suggestion that arrives late", async () => {
    const hook = asks({ open: "Return", reason: "x" });
    await answer(0, answerOf());
    await wait(LIVE_CHECKS_DELAY_MS);
    hook.rerender({ ...props, open: "Return", reason: "xy" });
    await wait(LIVE_CHECKS_DELAY_MS);
    await answer(2, answerOf("b"));
    await answer(1, answerOf("a"));
    expect(hook.result.current.rows.filter((r) => r.suggested).map((r) => r.text)).toEqual([
      "Sentinel change b.",
    ]);
  });

  it("says the session ended when a suggestion finds it over", async () => {
    const ended = renderHook(useSessionEnded, undefined);
    mounted.push(ended.unmount);
    const hook = asks({ open: "Return", reason: "The quote" });
    await answer(0, answerOf());
    await wait(LIVE_CHECKS_DELAY_MS);
    expect(requests[1]?.body).toMatchObject({ rationale: "The quote" });
    await act(async () => {
      requests[1]?.fail(
        new ApiError(401, {
          error: { code: "not_signed_in", message: "Sign in again.", request_id: null },
        }),
      );
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(ended.result.current).toBe(true);
    expect(hook.result.current.error).toBeInstanceOf(ApiError);
  });

  it("sends nothing offline", async () => {
    onlineManager.setOnline(false);
    asks();
    await wait(LIVE_CHECKS_DELAY_MS);
    expect(requests).toEqual([]);
  });
});
