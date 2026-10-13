import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@/testing/render-hook";
import { useRested } from "./use-rested";

describe("useRested", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("takes a value once it has rested, and never one replaced before then", () => {
    const { result, rerender, unmount } = renderHook<string, string>(
      (typed) => useRested(typed, 250),
      "",
    );
    rerender("ac");
    act(() => vi.advanceTimersByTime(200));
    rerender("acme");
    act(() => vi.advanceTimersByTime(200));
    expect(result.current).toBe("");
    act(() => vi.advanceTimersByTime(50));
    expect(result.current).toBe("acme");
    unmount();
  });
});
