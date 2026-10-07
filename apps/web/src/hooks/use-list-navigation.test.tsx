import { act } from "react";
import { describe, expect, it, vi } from "vitest";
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
});
