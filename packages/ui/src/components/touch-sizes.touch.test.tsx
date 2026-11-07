import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { PHONE, pointerAt, TABLET } from "../testing/pointer.ts";
import { render } from "../testing/render.tsx";
import { Button } from "./button.tsx";
import { Calendar } from "./calendar.tsx";
import { Input } from "./input.tsx";
import { NativeSelect, NativeSelectOption } from "./native-select.tsx";

const box = (selector: string) => {
  const r = (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
  return [Math.round(r.width), Math.round(r.height)];
};

beforeEach(() => pointerAt("coarse", TABLET));
afterEach(() => page.viewport(PHONE, 844));

// The size keys to the pointer, not the width: a tablet is tapped as a phone is (PH-3).
describe("a control's touch size under a coarse pointer at a tablet's width", () => {
  it("is 44 px tall on a touch Button, and 44 by 44 on a touch icon Button", async () => {
    await render(
      <>
        <Button size="sm" touch id="text">
          Save
        </Button>
        <Button size="icon-sm" touch id="icon" aria-label="Close" />
      </>,
    );
    expect(box("#text")[1]).toBe(44);
    expect(box("#icon")).toEqual([44, 44]);
  });

  it("is 44 px tall on an Input and a NativeSelect marked data-touch", async () => {
    await render(
      <>
        <Input data-touch="" id="input" aria-label="Name" />
        <NativeSelect data-touch="" id="select" aria-label="Stage">
          <NativeSelectOption value="a">Review</NativeSelectOption>
        </NativeSelect>
      </>,
    );
    expect(box("#input")[1]).toBe(44);
    expect(box("#select")[1]).toBe(44);
  });

  it("is 44 px on a Calendar's day", async () => {
    await render(<Calendar mode="single" defaultMonth={new Date(2026, 9, 1)} />);
    const day = `[data-day="${new Date(2026, 9, 15).toLocaleDateString()}"]`;
    expect(box(day)).toEqual([44, 44]);
  });
});
