import { afterEach, describe, expect, it } from "vitest";
import { renderHook } from "../testing/render-hook";
import { useReturnFocus } from "./layer-focus";

afterEach(() => {
  document.body.innerHTML = "";
});

/** A page with a search field, a row's button, and a menu whose item opens a layer. */
function page() {
  document.body.innerHTML = `
    <main id="main" tabindex="-1">
      <input id="search" />
      <ul><li><button id="row" type="button">Case 4</button></li></ul>
      <div role="menu"><div role="menuitem" tabindex="-1" id="item">Rename</div></div>
    </main>`;
  const get = (id: string) => document.getElementById(id) as HTMLElement;
  return { search: get("search"), row: get("row"), item: get("item") };
}

const press = (element: HTMLElement, type: "pointerdown" | "contextmenu" = "pointerdown") =>
  element.dispatchEvent(new Event(type, { bubbles: true }));

describe("where a layer returns focus (review S3, M2)", () => {
  it("returns to the control a press opened it from where the press focused nothing, as Safari's click", () => {
    const { row } = page();
    const hook = renderHook((open: boolean) => useReturnFocus(open, undefined), false as boolean);
    press(row);
    (document.activeElement as HTMLElement | null)?.blur();
    hook.rerender(true);
    expect(hook.result.current.finalFocus()).toBe(row);
  });

  it("returns to the row a long press opened its menu from, never to the field focused before it", () => {
    const { search, row, item } = page();
    search.focus();
    press(row, "contextmenu");
    item.focus();
    const hook = renderHook((open: boolean) => useReturnFocus(open, undefined), false as boolean);
    hook.rerender(true);
    item.remove();
    expect(hook.result.current.finalFocus()).toBe(row);
  });

  it("returns to the menu's control a menu's item was chosen from when it had focus", () => {
    const { row, item } = page();
    row.focus();
    item.focus();
    const hook = renderHook((open: boolean) => useReturnFocus(open, undefined), false as boolean);
    hook.rerender(true);
    item.remove();
    expect(hook.result.current.finalFocus()).toBe(row);
  });

  it("returns to the control inside another layer a press opened it from, where the press focused nothing", () => {
    document.body.innerHTML = `
      <main id="main" tabindex="-1">
        <div role="dialog"><button id="inner" type="button">Rename…</button></div>
      </main>`;
    const inner = document.getElementById("inner") as HTMLElement;
    const hook = renderHook((open: boolean) => useReturnFocus(open, undefined), false as boolean);
    press(inner);
    hook.rerender(true);
    expect(hook.result.current.finalFocus()).toBe(inner);
  });
});
