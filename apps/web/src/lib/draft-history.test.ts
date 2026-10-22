import { describe, expect, it } from "vitest";
import { arrivalOf, emptyHistory, HISTORY_LIMIT, recorded, redone, undone } from "./draft-history";

const removed = { said: "Removed Budget review", undoFocus: "card-budget" };

describe("draft history", () => {
  it("undoes and redoes a named act, and a new change drops what was undone", () => {
    let h = recorded(emptyHistory<string>(), "a", { act: removed });
    const back = undone(h, "b");
    expect(back?.value).toBe("a");
    expect(back?.step.act.said).toBe("Removed Budget review");
    h = back?.history ?? h;
    const again = redone(h, "a");
    expect(again?.value).toBe("b");
    h = undone(again?.history ?? h, "b")?.history ?? h;
    expect(h.future).toHaveLength(1);
    h = recorded(h, "a", { act: removed });
    expect(h.future).toEqual([]);
  });

  it("folds typing in one field into one step, named by its label", () => {
    let h = recorded(emptyHistory<string>(), "", { from: "name", label: "Name" });
    h = recorded(h, "B", { from: "name", label: "Name" });
    h = recorded(h, "Bu", { from: "name", label: "Name" });
    expect(h.past).toHaveLength(1);
    expect(undone(h, "Bud")?.value).toBe("");
    expect(h.past[0]?.act.said).toBe("change to Name");
    // Another field, or a named act between, is a step of its own.
    h = recorded(h, "Bud", { from: "description", label: "Description" });
    h = recorded(h, "Bud", { act: removed });
    h = recorded(h, "Bud", { from: "description", label: "Description" });
    expect(h.past).toHaveLength(4);
  });

  it("keeps the latest 100 steps, and has nothing to undo or redo when empty", () => {
    let h = emptyHistory<number>();
    for (let n = 0; n < HISTORY_LIMIT + 5; n++) h = recorded(h, n, { act: removed });
    expect(h.past).toHaveLength(HISTORY_LIMIT);
    expect(h.past[0]?.value).toBe(5);
    expect(undone(emptyHistory<number>(), 1)).toBeNull();
    expect(redone(emptyHistory<number>(), 1)).toBeNull();
  });
});

describe("a draft from another device (AU-11)", () => {
  const same = (a: string, b: string) => a === b;
  it("is taken while this tab changed nothing, asked about once it did, and ignored when equal", () => {
    expect(arrivalOf("b", "a", false, same)).toBe("adopt");
    expect(arrivalOf("b", "a", true, same)).toBe("ask");
    expect(arrivalOf("a", "a", true, same)).toBe("none");
  });

  it("goes on numbering steps after a reset, so an old toast never matches a new step", () => {
    const h = recorded(emptyHistory<string>(7), "a", { act: removed });
    expect(h.past[0]?.id).toBe(7);
  });
});
