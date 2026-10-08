import { onlineManager } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/render-hook";
import { ApiError, apiFetch, type Output } from "./api";
import { LIVE_CHECKS_DELAY_MS } from "./live-checks";
import { keyOf, useReturnAsks } from "./return-asks";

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
});

const props = {
  projectId: "p",
  caseId: "c",
  requirementId: "budget",
  returning: ["Return"],
  intended: "Return" as string | undefined,
  reason: "",
  enabled: true,
};
function asks(overrides: Partial<typeof props> = {}) {
  const hook = renderHook(useReturnAsks, { ...props, ...overrides });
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
  it("asks nothing until a returning outcome is under intent, then 400 ms after the last change, a key each", async () => {
    const hook = asks({ intended: undefined });
    await wait(LIVE_CHECKS_DELAY_MS * 2);
    expect(requests).toEqual([]);
    hook.rerender({ ...props });
    await wait(LIVE_CHECKS_DELAY_MS - 1);
    expect(requests).toEqual([]);
    await wait(1);
    expect(requests.map((r) => r.body)).toEqual([
      { project_id: "p", case_id: "c", requirement_id: "budget", outcome: "Return" },
    ]);
    // Before any answer, as after one, a change waits for the reason to settle.
    hook.rerender({ ...props, reason: "T" });
    await wait(LIVE_CHECKS_DELAY_MS - 1);
    hook.rerender({ ...props, reason: "The quote" });
    await wait(LIVE_CHECKS_DELAY_MS - 1);
    expect(requests).toHaveLength(1);
    await wait(1);
    expect(requests[1]?.body).toMatchObject({ rationale: "The quote" });
    expect(requests[0]?.key).not.toBe(requests[1]?.key);
  });

  it("asks for nothing where the process names no asks, or nothing returns", async () => {
    asks({ enabled: false });
    asks({ returning: [] });
    await wait(LIVE_CHECKS_DELAY_MS);
    expect(requests).toEqual([]);
  });

  it("follows the returning outcome under intent", async () => {
    asks({ returning: ["Return", "Send back"], intended: "Send back" });
    await wait(LIVE_CHECKS_DELAY_MS);
    expect(requests[0]?.body).toMatchObject({ outcome: "Send back" });
  });

  it("shows it is pending while the first answer is out, and not after", async () => {
    const hook = asks();
    await wait(LIVE_CHECKS_DELAY_MS);
    await wait(299);
    expect(hook.result.current.pending).toBe(false);
    await wait(1);
    expect(hook.result.current.pending).toBe(true);
    await answer(0, answerOf());
    expect(hook.result.current.pending).toBe(false);
  });

  it("drops an older answer that arrives late, and keeps the last answer through a failure", async () => {
    const hook = asks();
    await wait(LIVE_CHECKS_DELAY_MS);
    hook.rerender({ ...props, reason: "x" });
    await wait(LIVE_CHECKS_DELAY_MS);
    await answer(1, answerOf("b"));
    await answer(0, answerOf("a"));
    expect(hook.result.current.chosen.map((a) => a.text)).toEqual(["Sentinel change b."]);
    hook.rerender({ ...props, reason: "xy" });
    await wait(LIVE_CHECKS_DELAY_MS);
    const limited = new ApiError(422, {
      error: { code: "refused", message: "Sentinel limited.", request_id: null },
      refusal: { code: "checks-limited", message: "Sentinel limited." },
    });
    await act(async () => {
      requests[2]?.fail(limited);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(hook.result.current.error).toBe(limited);
    expect(hook.result.current.chosen.map((a) => a.text)).toEqual(["Sentinel change b."]);
  });

  it("keeps a suggestion shown and one added until removed, and a removal across answers", async () => {
    const hook = asks();
    await wait(LIVE_CHECKS_DELAY_MS);
    await answer(0, answerOf("a", "b"));
    act(() => hook.result.current.remove(keyOf(candidate("a", true))));
    act(() => hook.result.current.add(keyOf(candidate("c", false))));
    act(() => hook.result.current.addOwn("  Sign it.  "));
    hook.rerender({ ...props, reason: "again" });
    await wait(LIVE_CHECKS_DELAY_MS);
    // A later answer suggests "a" again and no longer "b"; "b" stays, by the run that suggested it.
    await answer(1, answerOf("a"));
    const { current } = hook.result;
    expect(current.chosen.map((a) => a.text)).toEqual([
      "Sentinel change b.",
      "Sentinel change c.",
      "Sign it.",
    ]);
    expect(current.addable.map((c) => c.about)).toEqual([{ field: "a" }]);
    expect(current.extra("Return")).toEqual({
      asks: [
        { about: { field: "b" }, origin: "suggested", check_run_id: "run-b" },
        { about: { field: "c" }, origin: "named" },
        { about: { other: true }, origin: "named", text: "Sign it." },
      ],
    });
    expect(current.extra("Approve")).toEqual({});
    act(() => hook.result.current.remove("own-0"));
    expect(hook.result.current.chosen.map((a) => a.text)).toEqual([
      "Sentinel change b.",
      "Sentinel change c.",
    ]);
  });

  it("sends nothing offline, and asks once the page is online again", async () => {
    onlineManager.setOnline(false);
    asks();
    await wait(LIVE_CHECKS_DELAY_MS);
    expect(requests).toEqual([]);
    act(() => onlineManager.setOnline(true));
    await wait(LIVE_CHECKS_DELAY_MS);
    expect(requests).toHaveLength(1);
  });
});
