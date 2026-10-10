import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@/testing/render-hook";
import {
  type ClaimTarget,
  claimTargetFor,
  type PrimaryList,
  pageKey,
  recalledCursor,
  rememberCursor,
  useClaimKeys,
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

describe("t and Shift with T", () => {
  it("take with t and release with Shift and T from anywhere but a field, a dialog, or a menu", () => {
    expect(press("t", document.body)).toBe("take");
    expect(press("t", inside("<button>Save</button>", "button"))).toBe("take");
    expect(press("t", inside('<a href="/">Case 12</a>', "a"))).toBe("take");
    expect(press("T", document.body, { shiftKey: true })).toBe("release");
    for (const [html, selector] of [
      ["<input>", "input"],
      ["<textarea></textarea>", "textarea"],
      ['<div contenteditable="true"></div>', "div"],
      ['<div role="dialog"><button>Close</button></div>', "button"],
      ['<div role="menu"><div role="menuitem">Take</div></div>', '[role="menuitem"]'],
      ['<div role="combobox">Pick</div>', "div"],
      ["<div inert><button>Hidden</button></div>", "button"],
    ] as const) {
      expect(press("t", inside(html, selector)), html).toBeUndefined();
      expect(press("T", inside(html, selector), { shiftKey: true }), html).toBeUndefined();
    }
  });

  it("leave t taken, held with a modifier, or composing, and T without Shift", () => {
    for (const mods of [
      { defaultPrevented: true },
      { altKey: true },
      { ctrlKey: true },
      { metaKey: true },
      { isComposing: true },
    ]) {
      expect(press("t", document.body, mods), JSON.stringify(mods)).toBeUndefined();
      expect(press("T", document.body, { ...mods, shiftKey: true })).toBeUndefined();
    }
    // Caps Lock gives T without Shift; only Shift with T releases.
    expect(press("T", document.body)).toBeUndefined();
  });

  it("leave j, k, the arrows, and Enter as they were", () => {
    expect(press("j", document.body)).toBe("next");
    expect(press("k", inside("<button>Take</button>", "button"))).toBe("previous");
    expect(press("ArrowDown", document.body, { shiftKey: true })).toBeUndefined();
    expect(press("Enter", document.body)).toBe("open");
  });

  const target = (rank: number, fields: Partial<ClaimTarget> = {}): ClaimTarget => ({
    element: () => document.body,
    take: vi.fn(),
    rank,
    ...fields,
  });
  const shown = (element: HTMLElement | null) => element !== null;

  it("act on the shown target that answers the key, the list's row before the requirement", () => {
    const row = target(1);
    const pane = target(0);
    expect(claimTargetFor([pane, row], "take", shown)).toBe(row);
    expect(claimTargetFor([row, pane], "take", shown)).toBe(row);
    const hidden = target(1, { element: () => null });
    expect(claimTargetFor([pane, hidden], "take", shown)).toBe(pane);
    expect(claimTargetFor([row, pane], "release", shown)).toBeUndefined();
    const mine = target(0, { take: undefined, release: vi.fn() });
    expect(claimTargetFor([row, mine], "release", shown)).toBe(mine);
    // Of equals, the latest.
    const later = target(1);
    expect(claimTargetFor([row, later], "take", shown)).toBe(later);
  });

  it("take the key from the page while a target is shown, and leave it once gone", () => {
    const button = document.createElement("button");
    // The test's document lays nothing out.
    button.checkVisibility = () => true;
    document.body.append(button);
    const take = vi.fn();
    const hook = renderHook(
      () => useClaimKeys({ element: () => button, take, rank: 0 }),
      undefined,
    );
    const keydown = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      document.body.dispatchEvent(event);
      return event;
    };
    expect(keydown({ key: "t" }).defaultPrevented).toBe(true);
    expect(take).toHaveBeenCalledOnce();
    // A key held down takes once; nothing to release leaves Shift and T alone.
    expect(keydown({ key: "t", repeat: true }).defaultPrevented).toBe(false);
    expect(keydown({ key: "T", shiftKey: true }).defaultPrevented).toBe(false);
    hook.unmount();
    expect(keydown({ key: "t" }).defaultPrevented).toBe(false);
    expect(take).toHaveBeenCalledOnce();
  });
});

describe("h and Shift with H", () => {
  it("snooze with h and unsnooze with Shift and H from anywhere but a field, a dialog, or a menu", () => {
    expect(press("h", document.body)).toBe("snooze");
    expect(press("h", inside('<a href="/">Case 12</a>', "a"))).toBe("snooze");
    expect(press("H", document.body, { shiftKey: true })).toBe("unsnooze");
    for (const [html, selector] of [
      ["<input>", "input"],
      ['<div role="dialog"><button>Close</button></div>', "button"],
      ['<div role="menu"><div role="menuitem">Tomorrow</div></div>', '[role="menuitem"]'],
    ] as const) {
      expect(press("h", inside(html, selector)), html).toBeUndefined();
      expect(press("H", inside(html, selector), { shiftKey: true }), html).toBeUndefined();
    }
    // Caps Lock gives H without Shift; only Shift with H unsnoozes.
    expect(press("H", document.body)).toBeUndefined();
    expect(press("h", document.body, { metaKey: true })).toBeUndefined();
  });

  it("act on the row that answers them, and leave t to the row that takes", () => {
    const element = () => document.body;
    const snoozing = { element, snooze: vi.fn(), rank: 1 };
    const taking = { element, take: vi.fn(), rank: 0 };
    const shown = (e: HTMLElement | null) => e !== null;
    expect(claimTargetFor([snoozing, taking], "snooze", shown)).toBe(snoozing);
    expect(claimTargetFor([snoozing, taking], "take", shown)).toBe(taking);
    expect(claimTargetFor([snoozing, taking], "unsnooze", shown)).toBeUndefined();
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
