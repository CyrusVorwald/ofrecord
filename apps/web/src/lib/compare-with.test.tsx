import { act } from "react";
import { describe, expect, it } from "vitest";
import { renderHook } from "@/testing/render-hook";
import { useCompareWith } from "./compare-with";

const v = (n: number) => ({ id: `v${n}`, version_number: n });

describe("useCompareWith (AU-3)", () => {
  it("offers the other versions newest first and orders the pair older first", () => {
    const { result } = renderHook(() => useCompareWith([v(1), v(2), v(3)], v(2), v(3)), {});
    expect(result.current.others.map((o) => o.id)).toEqual(["v3", "v1"]);
    expect([result.current.older?.id, result.current.newer?.id]).toEqual(["v2", "v3"]);
    act(() => result.current.choose("v1"));
    expect([result.current.older?.id, result.current.newer?.id]).toEqual(["v1", "v2"]);
  });

  it("compares nothing while no version is chosen", () => {
    const { result } = renderHook(() => useCompareWith([v(1)], v(1)), {});
    expect(result.current.other).toBeUndefined();
    expect(result.current.older).toBeUndefined();
  });
});
