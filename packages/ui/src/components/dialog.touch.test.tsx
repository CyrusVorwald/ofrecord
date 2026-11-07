import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { PHONE, pointerAt, settled, TABLET } from "../testing/pointer.ts";
import { render } from "../testing/render.tsx";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./dialog.tsx";
import { Sheet, SheetContent, SheetTitle } from "./sheet.tsx";

const LONG = "Purchase request for the regional office's replacement network equipment";

/** Close's box, once its layer is open. */
const close = async (slot: string) => {
  await expect.poll(() => document.querySelector(`[data-slot=${slot}]`)).toBeTruthy();
  await settled();
  return (document.querySelector(`[data-slot=${slot}]`) as HTMLElement).getBoundingClientRect();
};

const size = (box: DOMRect) => [Math.round(box.width), Math.round(box.height)];

beforeEach(() => pointerAt("coarse", TABLET));
afterEach(() => page.viewport(PHONE, 844));

describe("a layer's Close under a coarse pointer at a tablet's width", () => {
  it("is 44 by 44 on a dialog, and a long title stops short of it", async () => {
    await render(
      <Dialog open>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{LONG}</DialogTitle>
          </DialogHeader>
        </DialogContent>
      </Dialog>,
    );
    const box = await close("dialog-close");
    expect(size(box)).toEqual([44, 44]);
    const title = document.querySelector("[data-slot=dialog-title]") as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(title);
    // Every line of the title as it fell, and the box it may fill, clear of Close.
    const clear = (r: DOMRect) =>
      r.right <= box.left || box.right <= r.left || r.bottom <= box.top || box.bottom <= r.top;
    expect([...range.getClientRects()].every(clear)).toBe(true);
    expect(clear(title.getBoundingClientRect())).toBe(true);
  });

  // A sheet's title clearance is the web app's SidePanel's (its own stories); here only Close.
  it("is 44 by 44 on a sheet", async () => {
    await render(
      <Sheet open>
        <SheetContent>
          <SheetTitle>Ask</SheetTitle>
        </SheetContent>
      </Sheet>,
    );
    expect(size(await close("sheet-close"))).toEqual([44, 44]);
  });
});
