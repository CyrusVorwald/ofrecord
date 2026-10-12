import { onlineManager } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/render-hook";
import { doubtConnection, PROBE_MS, probe, useOnline, watchConnectivity } from "./online";

describe("useOnline", () => {
  it("follows the browser's online and offline events, and stops listening when unmounted", () => {
    let online = true;
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
    const { result, unmount } = renderHook(useOnline, undefined);
    expect(result.current).toBe(true);
    online = false;
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(result.current).toBe(false);
    online = true;
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(result.current).toBe(true);
    const removed = vi.spyOn(window, "removeEventListener");
    unmount();
    expect(removed.mock.calls.map(([type]) => type)).toEqual(["online", "offline"]);
  });
});

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("probe", () => {
  it("is online only when the server answers as OfRecord's does, not a portal's page or a failure", async () => {
    expect(await probe(async () => answer({ ok: true, profile: "dev" }))).toBe(true);
    expect(await probe(async () => new Response("<html>Sign in to the wifi</html>"))).toBe(false);
    expect(await probe(async () => answer({ ok: true }, 502))).toBe(false);
    expect(
      await probe(async () => {
        throw new TypeError("Failed to fetch");
      }),
    ).toBe(false);
  });
});

describe("watchConnectivity", () => {
  afterEach(() => {
    vi.useRealTimers();
    onlineManager.setOnline(true);
  });

  it("believes the browser's offline at once, but its online only once the server answers, asking every 500 ms", async () => {
    vi.useFakeTimers();
    let reachable = false;
    const fetcher = vi.fn(async () =>
      reachable ? answer({ ok: true }) : Promise.reject(new TypeError("Failed to fetch")),
    );
    const stop = watchConnectivity(fetcher as unknown as typeof fetch);
    window.dispatchEvent(new Event("offline"));
    expect(onlineManager.isOnline()).toBe(false);
    // The browser says it is back, as it does on a captive portal: still offline until asked.
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(PROBE_MS * 2);
    expect(onlineManager.isOnline()).toBe(false);
    const asked = fetcher.mock.calls.length;
    expect(asked).toBeGreaterThanOrEqual(2);
    reachable = true;
    await vi.advanceTimersByTimeAsync(PROBE_MS);
    expect(onlineManager.isOnline()).toBe(true);
    // Once answered it stops asking.
    const after = fetcher.mock.calls.length;
    await vi.advanceTimersByTimeAsync(PROBE_MS * 4);
    expect(fetcher.mock.calls.length).toBe(after);
    // A request that never reached the server puts it in doubt again.
    reachable = false;
    doubtConnection();
    await vi.advanceTimersByTimeAsync(0);
    expect(onlineManager.isOnline()).toBe(false);
    stop();
  });
});
