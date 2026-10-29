import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "../testing/render.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./dropdown-menu.tsx";

/** A menu whose trigger sits in the page's top right, as a row's or a header's More does. */
const Menu = ({ onSelect }: { onSelect: (item: string) => void }) => (
  <div style={{ display: "flex", justifyContent: "flex-end", padding: 16 }}>
    <DropdownMenu>
      <DropdownMenuTrigger>More</DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {["Rename", "Copy link", "Archive"].map((item) => (
          <DropdownMenuItem key={item} onClick={() => onSelect(item)}>
            {item}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
);

/** The menu that is open, once it has settled. */
const opened = async () => {
  await expect.poll(() => document.querySelector("[role=menu]")).toBeTruthy();
  return document.querySelector<HTMLElement>("[role=menu]") as HTMLElement;
};

describe("a menu on a phone", () => {
  it("is a bottom sheet over the page, its items 44 px, the arrows and Enter working in it, and Escape closing it to its trigger", async () => {
    const chosen: string[] = [];
    await render(<Menu onSelect={(item) => chosen.push(item)} />);
    const trigger = document.querySelector("button") as HTMLButtonElement;
    trigger.focus();
    await userEvent.keyboard("{Enter}");
    const menu = await opened();
    const box = menu.getBoundingClientRect();
    expect([Math.round(box.left), Math.round(box.width), Math.round(box.bottom)]).toEqual([
      0,
      window.innerWidth,
      window.innerHeight,
    ]);
    for (const item of menu.querySelectorAll("[role=menuitem]"))
      expect(item.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    // Behind it the page is covered, so a tap beside the sheet closes it rather than pressing the page.
    expect(document.querySelector("[data-slot=dropdown-menu-content]")).toBe(menu);
    await expect.poll(() => document.activeElement?.textContent).toBe("Rename");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(chosen).toEqual(["Copy link"]);
    await expect.poll(() => document.querySelector("[role=menu]")).toBeNull();
    await expect.poll(() => document.activeElement).toBe(trigger);
    await userEvent.keyboard("{Enter}");
    await opened();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.querySelector("[role=menu]")).toBeNull();
    await expect.poll(() => document.activeElement).toBe(trigger);
  });

  it("has a history entry of its own: Back closes it, and an item acts once the entry is gone", async () => {
    const chosen: string[] = [];
    await render(
      <Menu
        onSelect={(item) => {
          chosen.push(item);
        }}
      />,
    );
    const trigger = document.querySelector("button") as HTMLButtonElement;
    trigger.click();
    await opened();
    await expect.poll(() => window.history.state?.ofrecordLayer).toBeTruthy();
    window.history.back();
    await expect.poll(() => document.querySelector("[role=menu]")).toBeNull();
    expect(chosen).toEqual([]);
    trigger.click();
    const menu = await opened();
    (menu.querySelectorAll("[role=menuitem]")[2] as HTMLElement).click();
    await expect.poll(() => chosen).toEqual(["Archive"]);
    await expect.poll(() => document.querySelector("[role=menu]")).toBeNull();
    // The press ran after the sheet's entry was popped: the entry under it is the page's.
    expect(window.history.state?.ofrecordLayer).toBeUndefined();
    trigger.click();
    await opened();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.querySelector("[role=menu]")).toBeNull();
    await expect.poll(() => window.history.state?.ofrecordLayer).toBeUndefined();
  });

  it("opens a submenu in the sheet's place, with a row back to the menu", async () => {
    await render(
      <DropdownMenu>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Rename</DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Move to</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem>Grants</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    (document.querySelector("button") as HTMLButtonElement).click();
    const menu = await opened();
    (menu.querySelector("[aria-haspopup]") as HTMLElement).click();
    await expect.poll(() => document.querySelectorAll("[role=menu]").length).toBe(2);
    await expect.poll(() => getComputedStyle(menu).visibility).toBe("hidden");
    const back = document.querySelector<HTMLButtonElement>("[data-slot=dropdown-menu-sub-back]");
    expect(back?.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    back?.click();
    await expect.poll(() => document.querySelectorAll("[role=menu]").length).toBe(1);
    await expect.poll(() => getComputedStyle(menu).visibility).toBe("visible");
  });
});
