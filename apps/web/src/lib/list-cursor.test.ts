import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@/testing/render-hook";
import { type PrimaryList, usePrimaryList } from "./list-cursor";

afterEach(() => {
  document.body.replaceChildren();
});

describe("the page's primary list", () => {
  const row = document.createElement("a");
  // The test's document lays nothing out.
  row.checkVisibility = () => true;
  const list = (visible = true): PrimaryList => ({
    step: vi.fn(),
    openActive: vi.fn(),
    element: () => (visible ? row : null),
  });
  const keydown = (key: string, target: EventTarget = document.body) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };
  const press = (key: string, held: KeyboardEventInit) =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...held }),
    );

  it("takes the page's keys while shown, and lets them go once gone", () => {
    const primary = list();
    const hook = renderHook(() => usePrimaryList(primary), undefined);
    expect(keydown("j").defaultPrevented).toBe(true);
    expect(primary.step).toHaveBeenCalledWith("next");
    keydown("Enter");
    expect(primary.openActive).toHaveBeenCalledOnce();
    expect(keydown("/").defaultPrevented).toBe(false);
    hook.unmount();
    expect(keydown("k").defaultPrevented).toBe(false);
    expect(primary.step).toHaveBeenCalledOnce();
  });

  it("leaves the keys to the page while the list is hidden, as behind an open document", () => {
    const hidden = list(false);
    const hook = renderHook(() => usePrimaryList(hidden), undefined);
    expect(keydown("j").defaultPrevented).toBe(false);
    expect(hidden.step).not.toHaveBeenCalled();
    hook.unmount();
  });

  it("selects with x, Shift with j and k or an arrow, and Cmd with A, and clears with Escape only while rows are selected", () => {
    const selection = { toggle: vi.fn(), extend: vi.fn(), all: vi.fn(), clear: vi.fn() };
    const selectable = (count: number): PrimaryList => ({
      ...list(),
      selection: { ...selection, count },
    });
    const hook = renderHook(usePrimaryList, selectable(0));
    keydown("x");
    expect(selection.toggle).toHaveBeenCalledOnce();
    press("J", { shiftKey: true });
    press("ArrowDown", { shiftKey: true });
    press("K", { shiftKey: true });
    press("ArrowUp", { shiftKey: true });
    expect(selection.extend.mock.calls).toEqual([["next"], ["next"], ["previous"], ["previous"]]);
    // Off a Mac, as jsdom is, Ctrl with A selects them all, and the Windows key with A does not.
    press("a", { ctrlKey: true });
    press("a", { metaKey: true });
    expect(selection.all).toHaveBeenCalledOnce();
    expect(keydown("Escape").defaultPrevented).toBe(false);
    expect(selection.clear).not.toHaveBeenCalled();
    hook.rerender(selectable(2));
    expect(keydown("Escape").defaultPrevented).toBe(true);
    expect(selection.clear).toHaveBeenCalledOnce();
    hook.unmount();
  });
});
