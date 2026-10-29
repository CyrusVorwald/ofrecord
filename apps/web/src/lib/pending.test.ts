import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/render-hook";
import { useLoaderShown, usePendingIndicator } from "./pending";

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
