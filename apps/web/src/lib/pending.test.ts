import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/render-hook";
import { usePendingIndicator } from "./pending";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("usePendingIndicator", () => {
  it("shows the spinner only after 300 ms, and resets", () => {
    const { result, rerender } = renderHook(usePendingIndicator, false as boolean);
    expect(result.current).toBe(false);
    rerender(true);
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(299));
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(2));
    expect(result.current).toBe(true);
    rerender(false);
    expect(result.current).toBe(false);
    rerender(true);
    expect(result.current).toBe(false);
    // Pending that ends and comes back before 300 ms starts its wait again.
    act(() => vi.advanceTimersByTime(200));
    rerender(false);
    rerender(true);
    act(() => vi.advanceTimersByTime(150));
    expect(result.current).toBe(false);
  });
});
