import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@/testing/render-hook";
import {
  type PrimaryList,
  pageKey,
  recalledCursor,
  rememberCursor,
  usePrimaryList,
} from "./list-cursor";

const press = (key: string, target: EventTarget | null, mods: Partial<KeyboardEvent> = {}) =>
  pageKey({
    key,
    target,
    defaultPrevented: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    ...mods,
  });

const inside = (html: string, selector: string) => {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.append(host);
  return host.querySelector(selector) as HTMLElement;
};

afterEach(() => {
  document.body.replaceChildren();
});

describe("a key pressed on the page", () => {
  it("moves with j and k from anywhere but a field, a dialog, or a menu", () => {
    expect(press("j", document.body)).toBe("next");
    expect(press("k", document.body)).toBe("previous");
    expect(press("j", inside("<button>Save</button>", "button"))).toBe("next");
    for (const [html, selector] of [
      ["<input>", "input"],
      ["<textarea></textarea>", "textarea"],
      ["<select></select>", "select"],
      ['<div contenteditable="true"></div>', "div"],
      ['<div role="dialog"><button>Close</button></div>', "button"],
      ['<div role="menu"><div role="menuitem">Open</div></div>', '[role="menuitem"]'],
      ['<div role="listbox"><div role="option">One</div></div>', '[role="option"]'],
      ['<div role="combobox">Pick</div>', "div"],
      ["<div inert><button>Hidden</button></div>", "button"],
    ] as const) {
      expect(press("j", inside(html, selector)), html).toBeUndefined();
    }
  });

  it("moves with the arrows and opens with Enter only from no control", () => {
    expect(press("ArrowDown", document.body)).toBe("next");
    expect(press("ArrowUp", document.body)).toBe("previous");
    expect(press("Enter", document.body)).toBe("open");
    expect(press("Enter", inside('<main id="main" tabindex="-1"></main>', "main"))).toBe("open");
    expect(press("ArrowDown", inside('<h2 tabindex="-1">Approval</h2>', "h2"))).toBe("next");
    expect(press("Enter", inside("<button>Save</button>", "button"))).toBeUndefined();
    expect(press("ArrowDown", inside('<a href="/">Home</a>', "a"))).toBeUndefined();
    expect(press("ArrowDown", inside("<h2 tabindex='0'>Approval</h2>", "h2"))).toBeUndefined();
  });

  it("leaves a key taken, held with a modifier or Shift, or composing, and / and Escape", () => {
    for (const mods of [
      { defaultPrevented: true },
      { altKey: true },
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
      { isComposing: true },
    ]) {
      expect(press("j", document.body, mods), JSON.stringify(mods)).toBeUndefined();
    }
    expect(press("J", document.body, { shiftKey: true })).toBeUndefined();
    expect(press("/", document.body)).toBeUndefined();
    expect(press("Escape", document.body)).toBeUndefined();
  });
});

describe("the page's primary list", () => {
  const list = (visible = true): PrimaryList => ({
    step: vi.fn(),
    openActive: vi.fn(),
    visible: () => visible,
  });
  const keydown = (key: string, target: EventTarget = document.body) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };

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

  it("warns of a second on the same page", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const one = renderHook(() => usePrimaryList(list()), undefined);
    expect(warn).not.toHaveBeenCalled();
    const two = renderHook(() => usePrimaryList(list()), undefined);
    expect(warn).toHaveBeenCalledOnce();
    two.unmount();
    one.unmount();
  });
});

describe("the cursor by history entry", () => {
  it("recalls where the cursor was in the entry it was left in, and nowhere else", () => {
    rememberCursor("entry-1", { id: "b", index: 1 });
    rememberCursor("entry-1", { id: "c", index: 2 });
    expect(recalledCursor("entry-1")).toEqual({ id: "c", index: 2 });
    expect(recalledCursor("entry-2")).toBeUndefined();
  });
});
