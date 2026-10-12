import { onlineManager } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/render-hook";
import { PROBE_MS, probeConnection, useOnline } from "./online";

afterEach(() => {
  vi.useRealTimers();
  onlineManager.setOnline(true);
});

describe("useOnline", () => {
  it("follows the browser's online and offline events, and stops listening when unmounted", () => {
    const { result, unmount } = renderHook(useOnline, undefined);
    expect(result.current).toBe(true);
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(result.current).toBe(false);
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(result.current).toBe(true);
    const removed = vi.spyOn(window, "removeEventListener");
    unmount();
    expect(removed.mock.calls.map(([type]) => type)).toEqual(["online", "offline"]);
  });

  it("is offline while the probe finds no server, though the browser says it is online", async () => {
    vi.useFakeTimers();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    let reachable = false;
    const fetch = vi.fn(async () => {
      if (!reachable) throw new TypeError("Failed to fetch");
      return new Response(null, { status: 200 });
    });
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(useOnline, undefined);
    let stop = () => {};
    await act(async () => {
      stop = probeConnection();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetch).toHaveBeenCalledWith("/healthz", { method: "HEAD", cache: "no-store" });
    expect(result.current).toBe(false);
    reachable = true;
    await act(() => vi.advanceTimersByTimeAsync(PROBE_MS));
    expect(result.current).toBe(true);
    stop();
    await act(() => vi.advanceTimersByTimeAsync(PROBE_MS * 4));
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
