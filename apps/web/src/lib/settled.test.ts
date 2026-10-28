import { describe, expect, it } from "vitest";
import { renderHook } from "../testing/render-hook";
import { useSettled } from "./settled";

describe("useSettled (RL-3)", () => {
  it("keeps the value the shown rows were read with while a new read is pending", () => {
    const { result, rerender } = renderHook(
      ({ group, pending }: { group: string; pending: boolean }) => useSettled({ group }, pending),
      { group: "none", pending: false },
    );
    expect(result.current).toEqual({ group: "none" });
    // Grouping by Category asked: the old rows still show, so their own grouping does too.
    rerender({ group: "category", pending: true });
    expect(result.current).toEqual({ group: "none" });
    rerender({ group: "category", pending: false });
    expect(result.current).toEqual({ group: "category" });
    // A new object of the same display changes nothing.
    rerender({ group: "category", pending: true });
    expect(result.current).toEqual({ group: "category" });
  });
});
