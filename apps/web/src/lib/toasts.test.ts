import { afterEach, describe, expect, it, vi } from "vitest";
import { say, undoLatest } from "./toasts";

describe("a held write's toast (review R2-S2)", () => {
  afterEach(() => vi.useRealTimers());

  it("closes with its Undo at its deadline, however its own timer was held", async () => {
    vi.useFakeTimers();
    const undo = vi.fn();
    say("You are back. Your delegations ended.", { undo, deadline: 25_000 });
    await vi.advanceTimersByTimeAsync(24_000);
    // Paused or not, the toast's own timer is the toast's; the deadline is the write's.
    await vi.advanceTimersByTimeAsync(1_000);
    undoLatest();
    expect(undo).not.toHaveBeenCalled();
  });
});
