import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@/testing/render-hook";
import {
  type Action,
  type ActionKey,
  actionFor,
  answers,
  bind,
  type Chord,
  chordOf,
  commandOrAlt,
  ESCAPE_RANK,
  GO_KEYS,
  heard,
  inGroup,
  isSingleKey,
  keyParts,
  nearestFirst,
  pressed,
  registered,
  resolve,
  SEQUENCE_MS,
  SIDEBAR_KEY,
  setSingleKeys,
  useActions,
  writesLast,
} from "./actions";

const of = (id: string, key?: ActionKey, fields: Partial<Action> = {}): Action => ({
  id,
  label: id,
  key,
  scope: "page",
  kind: "navigate",
  run: vi.fn(),
  ...fields,
});
const chord = (key: string, shift = false, mod = false): Chord => ({
  key,
  shift,
  mod,
  noControl: true,
});
const always = () => true;

afterEach(() => {
  document.body.replaceChildren();
});

describe("the registry", () => {
  it("lists each caller's actions together, the innermost first, and forgets a caller once gone", () => {
    const outer = renderHook(() => useActions([of("outer")]), undefined);
    const inner = renderHook(() => useActions([of("inner-1"), of("inner-2")]), undefined);
    expect(registered().map((actions) => actions.map((a) => a.id))).toEqual([
      ["inner-1", "inner-2"],
      ["outer"],
    ]);
    inner.unmount();
    expect(registered().map((actions) => actions.map((a) => a.id))).toEqual([["outer"]]);
    outer.unmount();
    expect(registered()).toEqual([]);
  });

  it("keeps the latest actions a caller offers", () => {
    const hook = renderHook(({ id }: { id: string }) => useActions([of(id)]), { id: "first" });
    hook.rerender({ id: "second" });
    expect(registered()[0]?.map((a) => a.id)).toEqual(["second"]);
    hook.unmount();
  });

  it("runs the action a caller gave in its latest render, a fresh array each time, with no memo", () => {
    const ran: string[] = [];
    const hook = renderHook(
      ({ name }: { name: string }) =>
        useActions([of("open", undefined, { run: () => ran.push(name) })]),
      { name: "first" },
    );
    hook.rerender({ name: "second" });
    registered()[0]?.[0]?.run();
    expect(ran).toEqual(["second"]);
    hook.unmount();
  });

  it("puts actions under a palette heading, of the page and going somewhere unless they say", () => {
    const [plain, focus] = inGroup("Case 12", [
      { id: "a", label: "A", run: () => {} },
      { id: "b", label: "B", kind: "focus", run: () => {} },
    ]);
    expect(plain).toMatchObject({ group: "Case 12", scope: "page", kind: "navigate" });
    expect(focus?.kind).toBe("focus");
  });
});

describe("the palette's lead as it opens", () => {
  const group = (value: string, ...items: Action[]) => ({ value, items });
  const ids = (groups: { value: string; items: readonly Action[] }[]) =>
    groups.map((g) => `${g.value}: ${g.items.map((a) => a.id).join(" ")}`);
  const write = (id: string) => of(id, undefined, { kind: "soft" });
  const send = (id: string) => of(id, undefined, { kind: "command" });

  it("puts what goes or focuses before a write in its group, the rest in their order", () => {
    const { groups, safe } = writesLast([
      group(
        "List",
        write("export"),
        of("overdue"),
        send("take"),
        of("mine", undefined, { kind: "focus" }),
      ),
    ]);
    expect(safe).toBe(true);
    expect(ids(groups)).toEqual(["List: overdue mine export take"]);
  });

  it("moves the first group led by neither above any group of writes alone", () => {
    const { groups, safe } = writesLast([
      group("Recent", write("export")),
      group("Rows", send("take")),
      group("Case 12", of("open")),
      group("Go to", of("inbox")),
    ]);
    expect(safe).toBe(true);
    expect(ids(groups)).toEqual(["Case 12: open", "Recent: export", "Rows: take", "Go to: inbox"]);
  });

  it("leads with an action that can run, a disabled one after the rest of its group", () => {
    const off = of("next", undefined, { enabled: false });
    const { groups, safe } = writesLast([
      group("Record", off),
      group("List", off, of("open"), write("export")),
    ]);
    expect(safe).toBe(true);
    expect(ids(groups)).toEqual(["List: open next export", "Record: next"]);
    expect(writesLast([group("Record", off)]).safe).toBe(false);
  });

  it("says nothing safe leads when every item writes, and leaves the groups as they are", () => {
    const { groups, safe } = writesLast([group("2 cases", write("follow"), send("take"))]);
    expect(safe).toBe(false);
    expect(ids(groups)).toEqual(["2 cases: follow take"]);
  });
});

describe("an action's key", () => {
  it("is shown as the page shows keys, and named for aria-keyshortcuts but in a sequence", () => {
    expect(bind("t")).toMatchObject({ display: "T", aria: "T" });
    expect(bind("T", { shift: true }).aria).toBe("Shift+T");
    expect(bind("T", { shift: true }).display).toMatch(/^(⇧T|Shift T)$/);
    expect(bind("Escape")).toMatchObject({ display: "Esc", aria: "Escape" });
    expect(bind("ArrowDown").display).toBe("↓");
    expect(GO_KEYS.work.aria).toBeUndefined();
    expect(keyParts(GO_KEYS.work)).toEqual(["G", "W"]);
  });

  it("names the plus key Plus for aria-keyshortcuts, where '+' joins keys, and shows it as typed", () => {
    expect(bind("+")).toMatchObject({ display: "+", aria: "Plus" });
    expect(bind("+", { mod: true }).aria).toMatch(/^(Meta|Control)\+Plus$/);
  });

  it("answers a letter or a named key with Shift exactly, and a sign however it is typed", () => {
    expect(answers(bind("t"), chord("t"))).toBe(true);
    expect(answers(bind("t"), chord("T", true))).toBe(false);
    expect(answers(bind("T", { shift: true }), chord("T"))).toBe(false);
    expect(answers(bind("T", { shift: true }), chord("T", true))).toBe(true);
    // Redo's Shift, Cmd, Z, whichever case the platform reports the letter in.
    const redo = bind("z", { mod: true, shift: true });
    for (const key of ["z", "Z"])
      expect(answers(redo, { key, shift: true, mod: true, noControl: true })).toBe(true);
    expect(answers(redo, { key: "z", shift: false, mod: true, noControl: true })).toBe(false);
    expect(answers(bind("ArrowDown"), chord("ArrowDown", true))).toBe(false);
    expect(answers(bind("?"), chord("?", true))).toBe(true);
    expect(answers(bind("?"), chord("?"))).toBe(true);
    expect(answers(bind("/"), chord("?", true))).toBe(false);
  });

  it("answers from no control only when it says so, and never when another element hears it", () => {
    const enter = bind("Enter", { fromNoControl: true });
    expect(answers(enter, chord("Enter"))).toBe(true);
    expect(answers(enter, { key: "Enter", shift: false, mod: false, noControl: false })).toBe(
      false,
    );
    expect(answers(bind("j", { local: true }), chord("j"))).toBe(false);
  });

  it("answers a key held with Ctrl or Cmd only when it says so, as Cmd with Z undoes", () => {
    const undo = bind("z", { mod: true });
    expect(undo.display).toMatch(/^(⌘Z|Ctrl Z)$/);
    expect(undo.aria).toMatch(/^(Meta|Control)\+Z$/);
    expect(answers(undo, chord("z", false, true))).toBe(true);
    expect(answers(undo, chord("z"))).toBe(false);
    expect(answers(bind("t"), chord("t", false, true))).toBe(false);
  });

  it("answers an Alt key by its place, and a key without Alt never under it", () => {
    const allRead = bind("u", { alt: true });
    const under = { key: "¨", shift: false, mod: false, alt: true, code: "KeyU", noControl: true };
    expect(answers(allRead, under)).toBe(true);
    expect(answers(bind("u"), under)).toBe(false);
    expect(answers(allRead, chord("u"))).toBe(false);
    expect(allRead.aria).toBe("Alt+U");
  });

  it("answers Alt with a named key by the key, and Alt with a letter by its place", () => {
    const up = bind("ArrowUp", { alt: true });
    const held = { key: "ArrowUp", shift: false, mod: false, alt: true, code: "ArrowUp" };
    expect(answers(up, { ...held, noControl: false })).toBe(true);
    expect(answers(up, { ...held, key: "ArrowDown", code: "ArrowDown", noControl: false })).toBe(
      false,
    );
    expect(answers(bind("ArrowUp"), { ...held, noControl: false })).toBe(false);
    expect(up.aria).toBe("Alt+ArrowUp");
  });

  it("hears Alt with an arrow pressed in a dialog, which the page's own reader leaves alone", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const handle = document.createElement("button");
    dialog.append(handle);
    document.body.append(dialog);
    const press = {
      key: "ArrowUp",
      code: "ArrowUp",
      defaultPrevented: false,
      altKey: true,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      isComposing: false,
      target: handle,
    };
    expect(pressed(bind("ArrowUp", { alt: true }), press)).toBe(true);
    expect(pressed(bind("ArrowUp"), press)).toBe(false);
    // Alt held with Cmd or Ctrl is the system's, as the page's reader holds it.
    expect(
      pressed(bind("ArrowUp", { alt: true }), { ...press, metaKey: true, ctrlKey: true }),
    ).toBe(false);
    expect(chordOf({ ...press, target: document.body })).toBeUndefined();
    dialog.remove();
  });

  it("binds Cmd on an Apple platform and Alt elsewhere, where Ctrl's chord is the browser's", () => {
    const insights = commandOrAlt("i", { shift: true }, false);
    const placed = { key: "Î", shift: true, mod: false, alt: true, code: "KeyI", noControl: true };
    expect(answers(insights, placed)).toBe(true);
    expect(answers(insights, chord("I", true, true))).toBe(false);
    expect(insights).toMatchObject({ alt: true, display: "Alt Shift I", aria: "Alt+Shift+I" });
    expect(insights.mod).toBeUndefined();
    const toggle = commandOrAlt("j", {}, true);
    expect(toggle).toMatchObject({ key: "j", mod: true });
    expect(toggle.alt).toBeUndefined();
    expect(answers(toggle, chord("j", false, true))).toBe(true);
  });

  it("answers Cmd alone on a Mac and Ctrl alone elsewhere, and Control on a Mac only where it says so", () => {
    const base = {
      defaultPrevented: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      isComposing: false,
      target: document.body,
    };
    const held = (key: string, mods: Partial<typeof base>, onApple: boolean) =>
      chordOf({ ...base, key, ...mods }, onApple) as Chord;
    // Undo, select all, a condition's Duplicate and Group, and Redo.
    const keys: [ActionKey, string, boolean][] = [
      [bind("z", { mod: true }), "z", false],
      [bind("a", { mod: true }), "a", false],
      [bind("d", { mod: true }), "d", false],
      [bind("g", { mod: true }), "g", false],
      [bind("z", { mod: true, shift: true }), "Z", true],
    ];
    for (const [key, typed, shiftKey] of keys) {
      expect(answers(key, held(typed, { metaKey: true, shiftKey }, true))).toBe(true);
      expect(answers(key, held(typed, { ctrlKey: true, shiftKey }, true))).toBe(false);
      expect(answers(key, held(typed, { ctrlKey: true, shiftKey }, false))).toBe(true);
      expect(answers(key, held(typed, { metaKey: true, shiftKey }, false))).toBe(false);
    }
    // Off a Mac the Windows key (Linux's Super, ChromeOS's Search) is held apart too: Meta with a
    // letter is not the bare letter, so it runs no single-key action, and no key names it.
    for (const key of [bind("c"), bind("c", { mod: true }), bind("c", { shift: true })])
      expect(answers(key, held("c", { metaKey: true }, false))).toBe(false);
    expect(answers(bind("c"), held("c", {}, false))).toBe(true);
    // ⌃⇧I on a Mac is Linear's Focus issue description, not Insights' ⌘⇧I.
    const insights = bind("i", { mod: true, shift: true });
    expect(answers(insights, held("I", { metaKey: true, shiftKey: true }, true))).toBe(true);
    expect(answers(insights, held("I", { ctrlKey: true, shiftKey: true }, true))).toBe(false);
    // ⌃⇧F, Linear's Expand, is not ⌘⇧F, and is shown and named as Control.
    const expand = bind("f", { ctrl: true, shift: true });
    expect(answers(expand, held("F", { ctrlKey: true, shiftKey: true }, true))).toBe(true);
    expect(answers(expand, held("F", { metaKey: true, shiftKey: true }, true))).toBe(false);
    expect(expand.aria).toBe("Control+Shift+F");
  });

  it("hears a key its own element takes as the registry reads it, in a field too", () => {
    const field = document.createElement("input");
    document.body.append(field);
    const press = {
      key: "F",
      defaultPrevented: false,
      altKey: false,
      ctrlKey: true,
      metaKey: false,
      shiftKey: true,
      isComposing: false,
      target: field,
    };
    const expand = bind("f", { ctrl: true, shift: true });
    expect(pressed(expand, press, true)).toBe(true);
    expect(pressed(expand, { ...press, ctrlKey: false, metaKey: true }, true)).toBe(false);
    expect(pressed(expand, { ...press, isComposing: true }, true)).toBe(false);
    const offMac = bind("k", { alt: true, shift: true });
    expect(
      pressed(offMac, { ...press, key: "K", ctrlKey: false, altKey: true, code: "KeyK" }),
    ).toBe(true);
  });

  it("answers a sequence only after its keys, and the key alone only without them", () => {
    expect(answers(GO_KEYS.work, chord("w"))).toBe(false);
    expect(answers(GO_KEYS.work, chord("w"), ["g"])).toBe(true);
    expect(answers(bind("w"), chord("w"), ["g"])).toBe(false);
  });

  it("reads the menu key as Shift with F10, and nothing in a field, a dialog, or a menu", () => {
    const base = {
      defaultPrevented: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      isComposing: false,
    };
    expect(chordOf({ ...base, key: "ContextMenu", target: document.body })).toMatchObject({
      key: "F10",
      shift: true,
    });
    const field = document.createElement("input");
    document.body.append(field);
    // Cmd is the held key on a Mac, Ctrl elsewhere.
    expect(
      chordOf({ ...base, key: "z", metaKey: true, target: document.body }, true),
    ).toMatchObject({ key: "z", mod: true });
    expect(
      chordOf({ ...base, key: "z", ctrlKey: true, target: document.body }, false),
    ).toMatchObject({ key: "z", mod: true });
    // Alt with a letter is the page's, read by the key's place (macOS types a dead key under it);
    // Alt with anything else, or with Cmd, is not.
    expect(
      chordOf({ ...base, key: "Dead", code: "KeyU", altKey: true, target: document.body }),
    ).toMatchObject({ alt: true, code: "KeyU" });
    expect(
      chordOf({
        ...base,
        key: "z",
        code: "KeyZ",
        altKey: true,
        metaKey: true,
        target: document.body,
      }),
    ).toBeUndefined();
    expect(
      chordOf({ ...base, key: "ArrowUp", code: "ArrowUp", altKey: true, target: document.body }),
    ).toBeUndefined();
    // Cmd with Z in a field is the field's own undo.
    expect(chordOf({ ...base, key: "z", metaKey: true, target: field })).toBeUndefined();
    expect(chordOf({ ...base, key: "?", target: field })).toBeUndefined();
    expect(chordOf({ ...base, key: "Escape", target: field })).toBeUndefined();
  });
});

describe("where a key is the page's", () => {
  const at = (html: string, selector: string) => {
    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.append(host);
    return host.querySelector(selector) as HTMLElement;
  };

  it("is anywhere but a field, a dialog, a menu, a list box, or what is inert, and from no control only on the page, its content, or a heading read from", () => {
    // Each target, and the chord's noControl there, or null where the key is not the page's.
    const targets: [string, () => HTMLElement, boolean | null][] = [
      ["the page", () => document.body, true],
      ["its content", () => at('<main id="main" tabindex="-1"></main>', "main"), true],
      ["a heading read from", () => at('<h2 tabindex="-1">Approval</h2>', "h2"), true],
      ["a heading in the tab order", () => at('<h2 tabindex="0">Approval</h2>', "h2"), false],
      ["a button", () => at("<button>Save</button>", "button"), false],
      ["a link", () => at('<a href="/">Case 12</a>', "a"), false],
      ["an input", () => at("<input>", "input"), null],
      ["a text area", () => at("<textarea></textarea>", "textarea"), null],
      ["a select", () => at("<select></select>", "select"), null],
      ["an editable", () => at('<div contenteditable="true"></div>', "div"), null],
      ["a dialog", () => at('<div role="dialog"><button>Close</button></div>', "button"), null],
      [
        "a menu",
        () => at('<div role="menu"><div role="menuitem">Open</div></div>', '[role="menuitem"]'),
        null,
      ],
      [
        "a list box",
        () => at('<div role="listbox"><div role="option">One</div></div>', '[role="option"]'),
        null,
      ],
      ["a combobox", () => at('<div role="combobox">Pick</div>', "div"), null],
      ["what is inert", () => at("<div inert><button>Hidden</button></div>", "button"), null],
    ];
    for (const [where, target, noControl] of targets) {
      const key = {
        key: "j",
        target: target(),
        defaultPrevented: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        isComposing: false,
      };
      expect(chordOf(key)?.noControl ?? null, where).toBe(noControl);
      // Taken already, or composing text, a key is never the page's.
      expect(chordOf({ ...key, defaultPrevented: true }), where).toBeUndefined();
      expect(chordOf({ ...key, isComposing: true }), where).toBeUndefined();
    }
  });

  it("is the page's from the item chosen in a menu that has closed, while it fades out holding focus", () => {
    const key = {
      key: "Escape",
      defaultPrevented: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      isComposing: false,
    };
    const closing = at(
      '<div role="menu" data-closed data-ending-style><div role="menuitem">Select</div></div>',
      '[role="menuitem"]',
    );
    expect(chordOf({ ...key, target: closing })?.noControl).toBe(false);
    const open = at(
      '<div role="menu" data-open><div role="menuitem">Select</div></div>',
      '[role="menuitem"]',
    );
    expect(chordOf({ ...key, target: open })).toBeUndefined();
  });
});

describe("which action a key does", () => {
  it("is the highest rank in force, the latest of equals", () => {
    const low = of("low", bind("t"));
    const high = of("high", bind("t"), { rank: 2 });
    const later = of("later", bind("t"), { rank: 2 });
    expect(actionFor([low, high], chord("t"), always)).toBe(high);
    expect(actionFor([high, low], chord("t"), always)).toBe(high);
    expect(actionFor([high, later], chord("t"), always)).toBe(later);
  });

  it("passes over one disabled or whose control is not shown", () => {
    const disabled = of("disabled", bind("t"), { rank: 2, enabled: false, disabledReason: "Why" });
    const hidden = of("hidden", bind("t"), { rank: 1, element: () => null });
    const shown = of("shown", bind("t"));
    const visible = (element: HTMLElement | null) => element !== null;
    expect(actionFor([disabled, hidden, shown], chord("t"), visible)).toBe(shown);
    expect(actionFor([disabled], chord("t"), visible)).toBeUndefined();
  });

  it("acts on a row's control only while the row is the list's current row", () => {
    const row = document.createElement("li");
    row.innerHTML = "<button>Take</button>";
    document.body.append(row);
    const button = row.querySelector("button");
    const take = of("take", bind("t"), { scope: "row", element: () => button });
    const visible = (element: HTMLElement | null) => element !== null;
    expect(actionFor([take], chord("t"), visible)).toBeUndefined();
    row.setAttribute("data-active", "");
    expect(actionFor([take], chord("t"), visible)).toBe(take);
  });

  it("is taken from the page while its control is shown, once for a write held down, and left once its caller is gone", () => {
    const button = document.createElement("button");
    // The test's document lays nothing out.
    button.checkVisibility = () => true;
    document.body.append(button);
    const take = vi.fn();
    const hook = renderHook(
      () =>
        useActions([of("take", bind("t"), { kind: "command", element: () => button, run: take })]),
      undefined,
    );
    const keydown = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      document.body.dispatchEvent(event);
      return event;
    };
    expect(keydown({ key: "t" }).defaultPrevented).toBe(true);
    expect(keydown({ key: "t", repeat: true }).defaultPrevented).toBe(false);
    expect(take).toHaveBeenCalledOnce();
    hook.unmount();
    expect(keydown({ key: "t" }).defaultPrevented).toBe(false);
    expect(take).toHaveBeenCalledOnce();
  });

  it("closes the topmost layer with Escape: the document, the rows selected, the choice, the requirement, then back", () => {
    const back = of("back", bind("Escape"), { rank: ESCAPE_RANK.back });
    const requirement = of("requirement", bind("Escape"), { rank: ESCAPE_RANK.requirement });
    const selection = of("selection", bind("Escape"), { rank: ESCAPE_RANK.chosen });
    const selected = of("selected", bind("Escape"), { rank: ESCAPE_RANK.selected });
    const document_ = of("document", bind("Escape"), { rank: ESCAPE_RANK.document });
    const pressed = chord("Escape");
    expect(actionFor([requirement, selection, selected, document_], pressed, always)).toBe(
      document_,
    );
    expect(actionFor([document_, selection, requirement], pressed, always)).toBe(document_);
    expect(actionFor([requirement, selected, selection], pressed, always)).toBe(selected);
    expect(actionFor([requirement, selection], pressed, always)).toBe(selection);
    expect(actionFor([requirement], pressed, always)).toBe(requirement);
    // Back is the last rung, wherever it was registered.
    expect(actionFor([requirement, back], pressed, always)).toBe(requirement);
    expect(actionFor([back, selected], pressed, always)).toBe(selected);
    expect(actionFor([back], pressed, always)).toBe(back);
  });
});

describe("a sequence", () => {
  const work = of("work", GO_KEYS.work);
  const cases = of("cases", GO_KEYS.cases);
  const actions = [work, cases, of("take", bind("t"))];

  it("waits after its first key, and runs on its last within the window", () => {
    const first = resolve(actions, chord("g"), undefined, 1000, always);
    expect(first).toEqual({ pending: { keys: ["g"], at: 1000 } });
    expect(resolve(actions, chord("w"), first.pending, 1000 + SEQUENCE_MS, always)).toEqual({
      action: work,
    });
    expect(resolve(actions, chord("c"), first.pending, 1500, always)).toEqual({ action: cases });
  });

  it("is forgotten past its window, and a key that ends none does what it does alone", () => {
    const { pending } = resolve(actions, chord("g"), undefined, 0, always);
    expect(resolve(actions, chord("w"), pending, SEQUENCE_MS + 1, always)).toEqual({});
    expect(resolve(actions, chord("t"), pending, 10, always).action?.id).toBe("take");
    expect(resolve(actions, chord("x"), pending, 10, always)).toEqual({});
  });

  it("does not start with Shift held, nor where nothing it starts is in force", () => {
    expect(resolve(actions, chord("g", true), undefined, 0, always)).toEqual({});
    const hidden = [of("work", GO_KEYS.work, { enabled: false })];
    expect(resolve(hidden, chord("g"), undefined, 0, always)).toEqual({});
  });

  it("runs from the page's keys, G then W", () => {
    const go = vi.fn();
    const hook = renderHook(() => useActions([of("work", GO_KEYS.work, { run: go })]), undefined);
    const keydown = (key: string) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      return event;
    };
    expect(keydown("g").defaultPrevented).toBe(true);
    expect(go).not.toHaveBeenCalled();
    expect(keydown("w").defaultPrevented).toBe(true);
    expect(go).toHaveBeenCalledOnce();
    // W alone goes nowhere.
    expect(keydown("w").defaultPrevented).toBe(false);
    hook.unmount();
  });

  it("opens the shortcut help with ? from the page", () => {
    const help = vi.fn();
    const hook = renderHook(
      () => useActions([of("help", bind("?"), { scope: "global", run: help })]),
      undefined,
    );
    const event = new KeyboardEvent("keydown", {
      key: "?",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(help).toHaveBeenCalledOnce();
    hook.unmount();
  });
});

describe("single-key shortcuts (KB-7)", () => {
  afterEach(() => setSingleKeys(true));

  it("are the keys typed alone or in a sequence, never a chord or a named key", () => {
    for (const key of [bind("j"), bind("h", { shift: true }), bind("?"), SIDEBAR_KEY, GO_KEYS.work])
      expect(isSingleKey(key)).toBe(true);
    for (const key of [
      bind("z", { mod: true }),
      bind("u", { alt: true }),
      bind("Escape"),
      bind("ArrowDown"),
      bind("F10", { shift: true }),
    ])
      expect(isSingleKey(key)).toBe(false);
  });

  it("are heard only while on, and the chords always", () => {
    const actions = [
      of("next", bind("j")),
      of("work", GO_KEYS.work),
      of("undo", bind("z", { mod: true })),
    ];
    expect(heard(actions, true)).toEqual(actions);
    expect(heard(actions, false).map((a) => a.id)).toEqual(["undo"]);
  });

  it("do nothing from the page once turned off, while Cmd with Z still acts", () => {
    const next = vi.fn();
    const undo = vi.fn();
    const hook = renderHook(
      () =>
        useActions([
          of("next", bind("j"), { run: next }),
          of("work", GO_KEYS.work, { run: next }),
          of("undo", bind("z", { mod: true }), { scope: "global", run: undo }),
        ]),
      undefined,
    );
    const press = (key: string, init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      document.body.dispatchEvent(event);
      return event;
    };
    setSingleKeys(false);
    expect(press("j").defaultPrevented).toBe(false);
    // G starts no sequence, so W after it is not G then W.
    expect(press("g").defaultPrevented).toBe(false);
    expect(press("w").defaultPrevented).toBe(false);
    expect(next).not.toHaveBeenCalled();
    expect(press("z", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(undo).toHaveBeenCalledOnce();
    setSingleKeys(true);
    press("j");
    expect(next).toHaveBeenCalledOnce();
    hook.unmount();
  });
});

describe("nearestFirst", () => {
  const group = (value: string, ...scopes: Action["scope"][]) => ({
    value,
    items: scopes.map((scope) => ({ scope })),
  });

  it("leads with the rows selected, then the current row, then the requirement open, then the page", () => {
    const groups = [
      group("Filter and display", "page"),
      group("Go to", "global"),
      group("Approval", "requirement"),
      group("Case 12", "row", "row"),
      group("Selected rows", "selection"),
      group("Views", "page"),
    ];
    expect(nearestFirst(groups).map((g) => g.value)).toEqual([
      "Selected rows",
      "Case 12",
      "Approval",
      "Filter and display",
      "Go to",
      "Views",
    ]);
  });
});
