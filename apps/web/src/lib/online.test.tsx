import { onlineManager } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/render-hook";
import {
  doubtConnection,
  PROBE_MAX_MS,
  PROBE_MS,
  probe,
  probeDelay,
  useOnline,
  watchConnectivity,
} from "./online";

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("useOnline", () => {
  afterEach(() => {
    onlineManager.setOnline(true);
  });

  it("is offline at the browser's offline event, and online again once the server answers a probe", async () => {
    let up = false;
    const fetcher = vi.fn(async () =>
      up ? answer({ ok: true, profile: "dev" }) : Promise.reject(new TypeError("Failed to fetch")),
    );
    const stop = watchConnectivity(fetcher as unknown as typeof fetch);
    const { result, unmount } = renderHook(useOnline, undefined);
    expect(result.current).toBe(true);
    await act(async () => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(result.current).toBe(false);
    up = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    await vi.waitFor(() => expect(result.current).toBe(true));
    expect(fetcher).toHaveBeenCalledTimes(2);
    unmount();
    stop();
  });
});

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

  it("waits 0.5 s, then twice as long each time, up to 15 s", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(probeDelay)).toEqual([
      500, 1000, 2000, 4000, 8000, 15_000, 15_000, 15_000,
    ]);
  });

  it("asks less often as an outage lasts, nothing while the tab is hidden, and at once when it is shown", async () => {
    vi.useFakeTimers();
    let hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    const fetcher = vi.fn(async () => Promise.reject(new TypeError("Failed to fetch")));
    const stop = watchConnectivity(fetcher as unknown as typeof fetch);
    doubtConnection();
    // Asked at once, then about 0.5 s, 1, 2, 4, and 8 s apart: 6 questions in the first 16 s.
    await vi.advanceTimersByTimeAsync(16_500 * 1.1);
    expect(fetcher.mock.calls.length).toBe(6);
    // Then once every 15 s or so, not twice a second.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetcher.mock.calls.length).toBeLessThanOrEqual(11);
    expect(fetcher.mock.calls.length).toBeGreaterThanOrEqual(9);
    // A hidden tab asks nothing once its wait is up.
    hidden = true;
    await vi.advanceTimersByTimeAsync(PROBE_MAX_MS * 1.1);
    const whileHidden = fetcher.mock.calls.length;
    await vi.advanceTimersByTimeAsync(PROBE_MAX_MS * 4);
    expect(fetcher.mock.calls.length).toBe(whileHidden);
    // Shown again, it asks at once.
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher.mock.calls.length).toBe(whileHidden + 1);
    // Focus asks at once too.
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher.mock.calls.length).toBe(whileHidden + 2);
    stop();
  });

  it("believes the browser's offline at once, but its online only once the server answers", async () => {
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
    await vi.advanceTimersByTimeAsync(PROBE_MS * 4);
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
