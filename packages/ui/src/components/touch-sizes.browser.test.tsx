import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { PHONE, pointerAt, settled } from "../testing/pointer.ts";
import { render } from "../testing/render.tsx";
import { Button } from "./button.tsx";
import { Dialog, DialogContent, DialogTitle } from "./dialog.tsx";

const box = (selector: string) => {
  const r = (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
  return [Math.round(r.width), Math.round(r.height)];
};

beforeEach(() => pointerAt("fine", PHONE));
afterEach(() => page.viewport(1024, 768));

// The other half of the touch project's tablet: a phone's width alone gives no touch size, since a
// window that narrow with a mouse is pointed at, not tapped (PH-3).
describe("a touch control under a fine pointer at a phone's width", () => {
  it("keeps its own size: a small touch Button 28 px tall", async () => {
    await render(
      <Button size="sm" touch id="text">
        Save
      </Button>,
    );
    expect(box("#text")[1]).toBe(28);
  });

  it("keeps a dialog's Close at 28 by 28", async () => {
    await render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Rename</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    await expect.poll(() => document.querySelector("[data-slot=dialog-close]")).toBeTruthy();
    await settled();
    expect(box("[data-slot=dialog-close]")).toEqual([28, 28]);
  });
});
