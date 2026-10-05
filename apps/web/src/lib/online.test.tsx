import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/render-hook";
import { useOnline } from "./online";

afterEach(() => {
  vi.restoreAllMocks();
});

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
