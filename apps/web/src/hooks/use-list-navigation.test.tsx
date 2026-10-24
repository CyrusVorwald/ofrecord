import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { setSingleKeys } from "@/lib/actions";
import { renderHook } from "@/testing/render-hook";
import { useListNavigation } from "./use-list-navigation";

type Props = { ids: string[]; loading?: boolean };

function list(ids: string[]) {
  const onOpen = vi.fn();
  const hook = renderHook(({ ids, loading }: Props) => useListNavigation(ids, onOpen, loading), {
    ids,
  } as Props);
  const press = (id: string, key: string, mods: { ctrlKey?: boolean; metaKey?: boolean } = {}) => {
    const self = {};
    const event = {
      key,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      ...mods,
      target: self,
      currentTarget: self,
      preventDefault: vi.fn(),
    };
    act(() => hook.result.current.itemProps(id).onKeyDown(event as never));
    return event;
  };
  const stop = () =>
    ["a", "b", "c", "d", "e"].find((id) => hook.result.current.itemProps(id).tabIndex === 0);
  return { ...hook, onOpen, press, stop };
}

describe("moving through a list by keyboard", () => {
  it("leaves a key held with Ctrl or Meta to the browser", () => {
    const { press, stop } = list(["a", "b"]);
    for (const mods of [{ ctrlKey: true }, { metaKey: true }]) {
      for (const key of ["j", "ArrowDown"]) {
        expect(press("a", key, mods).preventDefault).not.toHaveBeenCalled();
      }
    }
    expect(stop()).toBe("a");
  });

  it("leaves a key pressed in a control inside the item to that control", () => {
    const { result, onOpen } = list(["a", "b"]);
    const event = { key: "Enter", target: {}, currentTarget: {}, preventDefault: vi.fn() };
    act(() => result.current.itemProps("a").onKeyDown(event as never));
    expect(onOpen).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("hears no J or K with single-key shortcuts off, and the arrows still (KB-7)", () => {
    const { press, stop } = list(["a", "b", "c"]);
    setSingleKeys(false);
    try {
      expect(press("a", "j").preventDefault).not.toHaveBeenCalled();
      expect(stop()).toBe("a");
      expect(press("a", "ArrowDown").preventDefault).toHaveBeenCalled();
      expect(stop()).toBe("b");
    } finally {
      setSingleKeys(true);
    }
  });

  it("opens the item Enter is pressed on", () => {
    const { press, onOpen } = list(["a", "b"]);
    press("b", "Enter");
    expect(onOpen).toHaveBeenCalledWith("b");
  });

  it("reaches either end with Home and End, and goes no further", () => {
    const { press, stop } = list(["a", "b", "c"]);
    press("a", "End");
    expect(stop()).toBe("c");
    expect(press("c", "j").preventDefault).toHaveBeenCalled();
    expect(stop()).toBe("c");
    press("c", "Home");
    expect(stop()).toBe("a");
  });

  it("keeps the item in focus when a row above it goes, and falls to the first when it goes", () => {
    const { press, stop, rerender } = list(["a", "b", "c"]);
    press("a", "End");
    rerender({ ids: ["b", "c"] });
    expect(stop()).toBe("c");
    rerender({ ids: ["d", "e"] });
    expect(stop()).toBe("d");
  });

  it("moves focus to the first row a page brings, wherever it lands, and not after none came", () => {
    const { result, rerender } = list(["a", "b"]);
    const element = (id: string) => {
      const node = document.createElement("li");
      node.focus = vi.fn();
      result.current.itemProps(id).ref(node);
      return node;
    };
    const c = element("c");
    result.current.focusFirstLoaded();
    rerender({ ids: ["a", "b"], loading: true });
    rerender({ ids: ["a", "c", "b"], loading: false });
    expect(c.focus).toHaveBeenCalledOnce();

    const d = element("d");
    result.current.focusFirstLoaded();
    rerender({ ids: ["a", "c", "b"], loading: true });
    rerender({ ids: ["a", "c", "b"], loading: false });
    rerender({ ids: ["a", "c", "b", "d"], loading: false });
    expect(d.focus).not.toHaveBeenCalled();
  });

  it("keeps the request through a render before the page starts loading", () => {
    const { result, rerender } = list(["a"]);
    const b = document.createElement("li");
    b.focus = vi.fn();
    result.current.itemProps("b").ref(b);
    result.current.focusFirstLoaded();
    rerender({ ids: ["a"], loading: false });
    rerender({ ids: ["a"], loading: true });
    rerender({ ids: ["a", "b"], loading: false });
    expect(b.focus).toHaveBeenCalledOnce();
  });

  it("gives the cursor to the row after one that goes, else the one before", () => {
    const { press, stop, rerender } = list(["a", "b", "c"]);
    press("a", "j");
    expect(stop()).toBe("b");
    rerender({ ids: ["a", "c"] });
    expect(stop()).toBe("c");
    rerender({ ids: ["a"] });
    expect(stop()).toBe("a");
  });

  it("puts the first step on the cursor's row, and moves from the second", () => {
    const onMove = vi.fn();
    const { result } = renderHook(
      ({ ids }: { ids: string[] }) => useListNavigation(ids, undefined, false, { onMove }),
      { ids: ["a", "b", "c"] },
    );
    act(() => result.current.step("next"));
    expect(result.current.active).toBe("a");
    expect(onMove).toHaveBeenLastCalledWith("a");
    act(() => result.current.step("next"));
    expect(result.current.active).toBe("b");
    act(() => result.current.step("last"));
    act(() => result.current.step("next"));
    expect(result.current.active).toBe("c");
    act(() => result.current.step("first"));
    expect(onMove).toHaveBeenLastCalledWith("a");
  });

  it("marks the cursor's row only once the list is in use", () => {
    const { result } = list(["a", "b"]);
    expect(result.current.itemProps("a")["data-active"]).toBeUndefined();
    act(() => result.current.itemProps("b").onFocus());
    expect(result.current.itemProps("b")["data-active"]).toBe("");
    expect(result.current.itemProps("a")["data-active"]).toBeUndefined();
  });

  it("opens the cursor's row once the list is in use, as the row opens itself without onOpen", () => {
    const { result, onOpen } = list(["a", "b"]);
    act(() => result.current.openActive());
    expect(onOpen).not.toHaveBeenCalled();
    act(() => result.current.step("next"));
    act(() => result.current.openActive());
    expect(onOpen).toHaveBeenCalledWith("b");

    const link = renderHook(() => useListNavigation(["a"]), undefined);
    const a = document.createElement("a");
    a.click = vi.fn();
    link.result.current.itemProps("a").ref(a);
    act(() => link.result.current.step("next"));
    act(() => link.result.current.openActive());
    expect(a.click).toHaveBeenCalledOnce();
  });
});

describe("selecting rows beside the cursor", () => {
  function selectable(ids: string[], test?: (id: string) => boolean) {
    const hook = renderHook(
      ({ ids }: Props) => useListNavigation(ids, undefined, false, { selectable: test ?? true }),
      { ids } as Props,
    );
    const shift = (id: string, key: string) => {
      const self = {};
      const event = {
        key,
        shiftKey: true,
        target: self,
        currentTarget: self,
        preventDefault: vi.fn(),
      };
      act(() => hook.result.current.itemProps(id).onKeyDown(event as never));
    };
    const picked = () => [...hook.result.current.selection.ids].sort();
    return { ...hook, shift, picked };
  }

  it("extends from the cursor's row with Shift and an arrow or J, and shrinks back with K", () => {
    const { shift, picked } = selectable(["a", "b", "c", "d"]);
    shift("a", "ArrowDown");
    expect(picked()).toEqual(["a", "b"]);
    shift("b", "J");
    expect(picked()).toEqual(["a", "b", "c"]);
    shift("c", "K");
    expect(picked()).toEqual(["a", "b"]);
  });

  it("toggles, selects every row, and lets go of a row that leaves the list", () => {
    const { result, picked, rerender } = selectable(["a", "b", "c"]);
    act(() => result.current.selection.toggle("b"));
    expect(picked()).toEqual(["b"]);
    act(() => result.current.selection.all());
    expect(picked()).toEqual(["a", "b", "c"]);
    rerender({ ids: ["a", "c"] });
    expect(picked()).toEqual(["a", "c"]);
    act(() => result.current.selection.clear());
    expect(picked()).toEqual([]);
  });

  it("holds a row through a moment out of the list", () => {
    // A taken row of My work keeps its id, its address, but may leave the list a moment.
    const hook = renderHook(
      ({ ids }: Props) => useListNavigation(ids, undefined, false, { selectable: true }),
      { ids: ["a", "b", "c"] } as Props,
    );
    const picked = () => [...hook.result.current.selection.ids].sort();
    act(() => hook.result.current.selection.toggle("a"));
    act(() => hook.result.current.selection.toggle("b"));
    hook.rerender({ ids: ["c"] });
    expect(picked()).toEqual([]);
    hook.rerender({ ids: ["a", "b", "c"] });
    expect(picked()).toEqual(["a", "b"]);
    act(() => hook.result.current.selection.only(["b"]));
    expect(picked()).toEqual(["b"]);
  });

  it("selects only the rows its test passes", () => {
    const { result, picked } = selectable(
      ["a", "b", "comments-c"],
      (id) => !id.startsWith("comments"),
    );
    act(() => result.current.selection.all());
    expect(picked()).toEqual(["a", "b"]);
    act(() => result.current.selection.toggle("comments-c"));
    expect(picked()).toEqual(["a", "b"]);
  });

  it("moves without selecting where rows may not be selected", () => {
    const { result, shift, picked } = selectable(["a", "b"], () => false);
    shift("a", "ArrowDown");
    expect(picked()).toEqual([]);
    expect(result.current.active).toBe("b");
  });
});
