import { describe, expect, it } from "vitest";
import { renderHook } from "@/testing/render-hook";
import { useSame } from "./use-same";

describe("useSame", () => {
  it("keeps the value it holds while a new one is equal, and takes one that differs", () => {
    const first = { mine: true, sort: "due" };
    const { result, rerender, unmount } = renderHook(useSame, first);
    rerender({ mine: true, sort: "due" });
    expect(result.current).toBe(first);
    const next = { mine: true, sort: "opened" };
    rerender(next);
    expect(result.current).toBe(next);
    unmount();
  });
});
