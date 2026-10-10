import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@/testing/render-hook";
import { type Action, type ActionKey, actionFor, bind, chordOf, useActions } from "./actions";
import { type PrimaryList, recalledCursor, rememberCursor, usePrimaryList } from "./list-cursor";

// The page's keys as the registry answers them: a primary list's, take and release (2), and
// snooze and unsnooze.
const of = (id: string, key: ActionKey, fields: Partial<Action> = {}): Action => ({
  id,
  label: id,
  key,
  scope: "page",
  kind: "focus",
  run: vi.fn(),
  ...fields,
});
const pageKeys = [
  of("next", bind("j")),
  of("previous", bind("k")),
  of("next", bind("ArrowDown", { fromNoControl: true })),
  of("previous", bind("ArrowUp", { fromNoControl: true })),
  of("open", bind("Enter", { fromNoControl: true })),
  of("take", bind("t"), { kind: "command" }),
  of("release", bind("T", { shift: true }), { kind: "command" }),
  of("snooze", bind("h")),
  of("unsnooze", bind("H", { shift: true }), { kind: "soft" }),
];

const press = (key: string, target: EventTarget | null, mods: Partial<KeyboardEvent> = {}) => {
  const chord = chordOf({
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
  return chord && actionFor(pageKeys, chord, () => true)?.id;
};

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

  const target = (rank: number, fields: Partial<Action> = {}): Action =>
    of("take", bind("t"), { element: () => document.body, kind: "command", rank, ...fields });
  const shown = (element: HTMLElement | null) => element !== null;
  const t = { key: "t", shift: false, mod: false, noControl: true };

  it("act on the shown target that answers the key, the list's row before the requirement", () => {
    const row = target(1);
    const pane = target(0);
    expect(actionFor([pane, row], t, shown)).toBe(row);
    expect(actionFor([row, pane], t, shown)).toBe(row);
    const hidden = target(1, { element: () => null });
    expect(actionFor([pane, hidden], t, shown)).toBe(pane);
    const release = { key: "T", shift: true, mod: false, noControl: true };
    expect(actionFor([row, pane], release, shown)).toBeUndefined();
    const mine = target(0, { id: "release", key: bind("T", { shift: true }) });
    expect(actionFor([row, mine], release, shown)).toBe(mine);
    // Of equals, the latest.
    const later = target(1);
    expect(actionFor([row, later], t, shown)).toBe(later);
    // Disabled, as offline, it answers nothing.
    expect(actionFor([target(1, { enabled: false })], t, shown)).toBeUndefined();
  });

  it("act on a row's control only while the row is the list's current row", () => {
    const button = inside("<li><button>Take</button></li>", "button");
    const take = target(1, { scope: "row", element: () => button });
    expect(actionFor([take], t, shown)).toBeUndefined();
    button.parentElement?.setAttribute("data-active", "");
    expect(actionFor([take], t, shown)).toBe(take);
  });

  it("take the key from the page while a target is shown, and leave it once gone", () => {
    const button = document.createElement("button");
    // The test's document lays nothing out.
    button.checkVisibility = () => true;
    document.body.append(button);
    const take = vi.fn();
    const hook = renderHook(
      () => useActions([target(0, { element: () => button, run: take })]),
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

  it("act on the current row that answers them, and leave t to the row that takes", () => {
    const button = inside("<li data-active><button>Snooze</button></li>", "button");
    const element = () => button;
    const shown = (e: HTMLElement | null) => e !== null;
    const snoozing = of("snooze", bind("h"), { scope: "row", element, rank: 1 });
    const taking = of("take", bind("t"), { scope: "row", element, rank: 1, kind: "command" });
    const h = { key: "h", shift: false, mod: false, noControl: true };
    expect(actionFor([snoozing, taking], h, shown)).toBe(snoozing);
    expect(actionFor([snoozing, taking], { ...h, key: "t" }, shown)).toBe(taking);
    expect(actionFor([snoozing, taking], { ...h, key: "H", shift: true }, shown)).toBeUndefined();
  });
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
