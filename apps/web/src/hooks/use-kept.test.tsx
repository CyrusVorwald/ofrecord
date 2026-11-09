import { describe, expect, it } from "vitest";
import { renderHook } from "@/testing/render-hook";
import { useKept } from "./use-kept";

describe("useKept", () => {
  it("answers the value while it is kept, and the last kept one once it is not", () => {
    const { result, rerender, unmount } = renderHook(
      ({ value }: { value: string | null }) => useKept(value, value !== null),
      { value: null as string | null },
    );
    expect(result.current).toBeNull();
    rerender({ value: "first" });
    expect(result.current).toBe("first");
    rerender({ value: null });
    expect(result.current).toBe("first");
    rerender({ value: "second" });
    rerender({ value: null });
    expect(result.current).toBe("second");
    unmount();
  });

  it("takes a copy made on each render once, never storing it again", () => {
    let renders = 0;
    const { result, unmount } = renderHook(() => {
      renders += 1;
      return useKept({ step: 1 }, true);
    }, undefined);
    expect(result.current).toEqual({ step: 1 });
    expect(renders).toBeLessThan(5);
    unmount();
  });
});
