import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/render-hook";
import { useHeld, useLoaderShown, usePendingIndicator } from "./pending";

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

describe("useLoaderShown", () => {
  it("shows after 350 ms, then for at least 500 ms, and never for a quick read", () => {
    const { result, rerender } = renderHook(useLoaderShown, false as boolean);
    rerender(true);
    act(() => vi.advanceTimersByTime(349));
    expect(result.current).toBe(false);
    // A read that answers before 350 ms shows nothing.
    rerender(false);
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current).toBe(false);
    rerender(true);
    act(() => vi.advanceTimersByTime(351));
    expect(result.current).toBe(true);
    // Answered 100 ms after it showed, it stays until 500 ms have passed.
    act(() => vi.advanceTimersByTime(100));
    rerender(false);
    expect(result.current).toBe(true);
    act(() => vi.advanceTimersByTime(399));
    expect(result.current).toBe(true);
    act(() => vi.advanceTimersByTime(2));
    expect(result.current).toBe(false);
  });

  it("stays shown when the list is read again within its hold", () => {
    const { result, rerender } = renderHook(useLoaderShown, true as boolean);
    act(() => vi.advanceTimersByTime(351));
    rerender(false);
    act(() => vi.advanceTimersByTime(100));
    rerender(true);
    act(() => vi.advanceTimersByTime(600));
    expect(result.current).toBe(true);
    rerender(false);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe(false);
  });
});

describe("useHeld", () => {
  it("shows a quick read's data at once, and holds a slow one's placeholder for 500 ms once shown", () => {
    const quick = renderHook(useHeld<string>, undefined as string | undefined);
    act(() => vi.advanceTimersByTime(200));
    quick.rerender("rows");
    expect(quick.result.current).toBe("rows");

    const slow = renderHook(useHeld<string>, undefined as string | undefined);
    act(() => vi.advanceTimersByTime(351));
    expect(slow.result.current).toBeUndefined();
    // Answered 100 ms after the placeholder showed: it stays until 500 ms have passed.
    act(() => vi.advanceTimersByTime(100));
    slow.rerender("rows");
    expect(slow.result.current).toBeUndefined();
    act(() => vi.advanceTimersByTime(399));
    expect(slow.result.current).toBeUndefined();
    act(() => vi.advanceTimersByTime(2));
    expect(slow.result.current).toBe("rows");
  });
});
