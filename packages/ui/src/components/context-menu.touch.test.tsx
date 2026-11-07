import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { PHONE, pointerAt, settled, TABLET } from "../testing/pointer.ts";
import { render } from "../testing/render.tsx";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "./context-menu.tsx";

/** A list's row with its menu, as a row menu draws it: a long press or a right press opens it. */
const Row = ({ onSelect }: { onSelect: (item: string) => void }) => (
  <ContextMenu>
    <ContextMenuTrigger render={<div style={{ padding: 16 }} />}>Grant 35</ContextMenuTrigger>
    <ContextMenuContent>
      {["Open", "Copy link", "Archive"].map((item) => (
        <ContextMenuItem
          key={item}
          onClick={() => onSelect(item)}
          {...(item === "Copy link" ? { "data-in-gesture": "" } : {})}
        >
          {item}
        </ContextMenuItem>
      ))}
    </ContextMenuContent>
  </ContextMenu>
);

/** The menu that is open, once it has settled. */
const opened = async () => {
  await expect.poll(() => document.querySelector("[role=menu]")).toBeTruthy();
  return document.querySelector<HTMLElement>("[role=menu]") as HTMLElement;
};
const gone = () => expect.poll(() => document.querySelector("[role=menu]")).toBeNull();

/** Holds a finger on `element` past the long press's delay, then lifts it. */
async function longPress(element: HTMLElement) {
  const box = element.getBoundingClientRect();
  const touch = new Touch({
    identifier: 1,
    target: element,
    clientX: box.left + 24,
    clientY: box.top + box.height / 2,
  });
  const init = { bubbles: true, cancelable: true, touches: [touch], changedTouches: [touch] };
  element.dispatchEvent(new TouchEvent("touchstart", init));
  await new Promise((done) => setTimeout(done, 650));
  element.dispatchEvent(
    new TouchEvent("touchend", { ...init, touches: [], changedTouches: [touch] }),
  );
}

describe("a row's menu on a phone", () => {
  it("opens from a long press as a bottom sheet at the screen's foot, its items 44 px", async () => {
    await render(<Row onSelect={() => {}} />);
    await longPress(document.querySelector("[data-slot=context-menu-trigger]") as HTMLElement);
    const menu = await opened();
    await expect
      .poll(() => {
        const box = menu.getBoundingClientRect();
        return [Math.round(box.left), Math.round(box.width), Math.round(box.bottom)];
      })
      .toEqual([0, window.innerWidth, window.innerHeight]);
    for (const item of menu.querySelectorAll("[role=menuitem]"))
      expect(item.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  });

  it("has a history entry of its own: Back closes it, an item acts once the entry is gone, and Copy link acts in the press", async () => {
    const chosen: string[] = [];
    let inPress = false;
    await render(<Row onSelect={(item) => chosen.push(`${item} ${inPress}`)} />);
    const row = document.querySelector("[data-slot=context-menu-trigger]") as HTMLElement;
    window.history.pushState({ page: "here" }, "");
    await longPress(row);
    await opened();
    await expect.poll(() => window.history.state?.ofrecordLayer).toBeTruthy();
    window.history.back();
    await gone();
    expect(chosen).toEqual([]);
    await expect.poll(() => window.history.state?.page).toBe("here");

    await longPress(row);
    let menu = await opened();
    await expect.poll(() => window.history.state?.ofrecordLayer).toBeTruthy();
    inPress = true;
    (menu.querySelectorAll("[role=menuitem]")[2] as HTMLElement).click();
    inPress = false;
    // Held until the sheet's entry is popped, then pressed again from the page's own entry.
    await expect.poll(() => chosen).toEqual(["Archive false"]);
    await gone();
    expect(window.history.state?.ofrecordLayer).toBeUndefined();
    expect(window.history.state?.page).toBe("here");

    await longPress(row);
    menu = await opened();
    await expect.poll(() => window.history.state?.ofrecordLayer).toBeTruthy();
    inPress = true;
    (menu.querySelectorAll("[role=menuitem]")[1] as HTMLElement).click();
    inPress = false;
    expect(chosen).toEqual(["Archive false", "Copy link true"]);
    await gone();
    await expect.poll(() => window.history.state?.page).toBe("here");
  });

  it("opens a submenu in the sheet's place, with a row back to the menu", async () => {
    await render(
      <ContextMenu>
        <ContextMenuTrigger render={<div style={{ padding: 16 }} />}>Grant 35</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem>Open</ContextMenuItem>
          <ContextMenuSub>
            <ContextMenuSubTrigger>Move to</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <ContextMenuItem>Grants</ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
        </ContextMenuContent>
      </ContextMenu>,
    );
    await longPress(document.querySelector("[data-slot=context-menu-trigger]") as HTMLElement);
    const menu = await opened();
    (menu.querySelector("[aria-haspopup]") as HTMLElement).click();
    await expect.poll(() => document.querySelectorAll("[role=menu]").length).toBe(2);
    await expect.poll(() => getComputedStyle(menu).visibility).toBe("hidden");
    const back = document.querySelector<HTMLButtonElement>("[data-slot=context-menu-sub-back]");
    expect(back?.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    back?.click();
    await expect.poll(() => document.querySelectorAll("[role=menu]").length).toBe(1);
    await expect.poll(() => getComputedStyle(menu).visibility).toBe("visible");
  });
});

// The item's height keys to the pointer and its type to the width: a tablet taps a popup menu's
// items as a phone taps its sheet's, and reads them at the desktop's 14 px (PH-3, VS-2).
describe("a row's menu under a coarse pointer at a tablet's width", () => {
  afterEach(() => page.viewport(PHONE, 844));

  it("is a popup by its trigger, not a sheet, its items 44 px and read at 14 px", async () => {
    await pointerAt("coarse", TABLET);
    await render(<Row onSelect={() => {}} />);
    await longPress(document.querySelector("[data-slot=context-menu-trigger]") as HTMLElement);
    const menu = await opened();
    await settled();
    expect(Math.round(menu.getBoundingClientRect().width)).toBeLessThan(window.innerWidth);
    const items = [...menu.querySelectorAll<HTMLElement>("[role=menuitem]")];
    expect(items.length).toBe(3);
    for (const item of items) {
      expect(item.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
      expect(getComputedStyle(item).fontSize).toBe("14px");
    }
  });
});
