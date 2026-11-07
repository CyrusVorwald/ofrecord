import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { PHONE, pointerAt, settled, TABLET } from "../testing/pointer.ts";
import { render } from "../testing/render.tsx";
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
  ComboboxValue,
} from "./combobox.tsx";

/** Names of one length, so the chips are one width and, two to a row, each X sits under the X above. */
const NAMES = ["Budget A", "Budget B", "Budget C", "Budget D", "Budget E"];

/** The remove button a tap at (x, y) lands on, if any. */
const tapped = (x: number, y: number) =>
  document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-slot=combobox-chip-remove]") ?? null;

/** A box grown by `by` px on every side. */
const grown = (box: DOMRect, by: number) =>
  new DOMRect(box.x - by, box.y - by, box.width + 2 * by, box.height + 2 * by);

/** Whether two boxes share any area; boxes that only touch do not. */
const overlap = (a: DOMRect, b: DOMRect) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Where a tap 5 px past an edge of `button`, inside its 44 px area, lands on something else. */
function misses(button: HTMLElement): string[] {
  const box = button.getBoundingClientRect();
  const [midX, midY] = [box.x + box.width / 2, box.y + box.height / 2];
  return [
    [box.left - 5, midY],
    [box.right + 5, midY],
    [midX, box.top - 5],
    [midX, box.bottom + 5],
  ]
    .filter(([x, y]) => tapped(x as number, y as number) !== button)
    .map(
      ([x, y]) =>
        `${button.getAttribute("aria-label")} at ${(x as number) - box.left},${(y as number) - box.top}`,
    );
}

describe("a chip on a phone", () => {
  it("is 32 px with its X, whose 44 px area reaches no neighbour, the field or another X", async () => {
    await render(
      <Combobox multiple items={NAMES} defaultValue={NAMES}>
        <ComboboxChips style={{ width: 220 }}>
          <ComboboxValue>
            {(values: string[]) => (
              <>
                {values.map((name) => (
                  <ComboboxChip key={name} removeLabel={`Remove ${name}`}>
                    {name}
                  </ComboboxChip>
                ))}
                <ComboboxChipsInput aria-label="References" />
              </>
            )}
          </ComboboxValue>
        </ComboboxChips>
      </Combobox>,
    );
    const buttons = [...document.querySelectorAll<HTMLElement>("[data-slot=combobox-chip-remove]")];
    expect(buttons).toHaveLength(NAMES.length);
    for (const button of buttons) {
      const chip = button.closest("[data-slot=combobox-chip]")?.getBoundingClientRect();
      const { width, height } = button.getBoundingClientRect();
      expect([width, height, chip?.height]).toEqual([32, 32, 32]);
    }
    // The case the test is for: an X under another, a row's height below (the letters' widths
    // differ by a pixel or so).
    const boxes = buttons.map((button) => button.getBoundingClientRect());
    expect(
      boxes.some((a) => boxes.some((b) => Math.abs(b.left - a.left) < 2 && b.top - a.top === 44)),
    ).toBe(true);
    // Each X's 44 px area, its 32 px box grown by 6 px, overlaps no other X's area and not the input.
    const areas = boxes.map((box) => grown(box, 6));
    const input = document.querySelector("[aria-label=References]")?.getBoundingClientRect();
    const crossings = areas.flatMap((a, i) => [
      ...areas
        .slice(i + 1)
        .filter((b) => overlap(a, b))
        .map(() => `${NAMES[i]} and another X`),
      ...(input && overlap(a, input) ? [`${NAMES[i]} and the input`] : []),
    ]);
    expect(crossings).toEqual([]);
    expect(buttons.flatMap(misses)).toEqual([]);
  });

  it("names its remove button whenever it shows one (checked by tsc)", () => {
    // @ts-expect-error a chip with a remove button names it
    const unnamed = <ComboboxChip>Budget</ComboboxChip>;
    const plain = <ComboboxChip showRemove={false}>Budget</ComboboxChip>;
    expect([unnamed, plain]).toHaveLength(2);
  });
});

/** A filter menu as the case list's: a trigger, a search field, and options, a sheet on a phone. */
const Filter = ({ items, onPick }: { items: string[]; onPick: (item: string) => void }) => (
  <Combobox
    phoneSheet
    items={items}
    value={null}
    onValueChange={(v: string | null) => v && onPick(v)}
  >
    <ComboboxTrigger>Filter</ComboboxTrigger>
    <ComboboxContent phoneSheet aria-label="Filter">
      <ComboboxInput showTrigger={false} aria-label="Filter by" />
      <ComboboxList aria-label="Filters">
        {(item: string) => (
          <ComboboxItem key={item} value={item}>
            {item}
          </ComboboxItem>
        )}
      </ComboboxList>
    </ComboboxContent>
  </Combobox>
);

const sheet = async () => {
  await expect.poll(() => document.querySelector("[data-slot=combobox-content]")).toBeTruthy();
  return document.querySelector<HTMLElement>("[data-slot=combobox-content]") as HTMLElement;
};
const gone = () =>
  expect.poll(() => document.querySelector("[data-slot=combobox-content][data-open]")).toBeNull();

describe("a combobox sheet on a phone (records-lists RL-17, review S7)", () => {
  it("is the whole visible screen, its search at its top and its options 44 px, so the keyboard covers neither (review M3)", async () => {
    await render(<Filter items={["Active", "Overdue"]} onPick={() => {}} />);
    (document.querySelector("[data-slot=combobox-trigger]") as HTMLElement).click();
    const popup = await sheet();
    await expect
      .poll(() => {
        const box = popup.getBoundingClientRect();
        return [Math.round(box.left), Math.round(box.width), Math.round(box.bottom)];
      })
      .toEqual([0, window.innerWidth, window.innerHeight]);
    for (const option of popup.querySelectorAll("[role=option]"))
      expect(option.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    // The visual viewport's height, so a keyboard that shrinks it shrinks the sheet too.
    expect(Math.round(popup.getBoundingClientRect().top)).toBe(0);
    const search = popup.querySelector("input") as HTMLInputElement;
    expect(Math.round(search.getBoundingClientRect().top)).toBeLessThan(20);
  });

  it("puts focus in an input inside the tap that opens it, so iOS raises the keyboard on that tap", async () => {
    await render(<Filter items={["Active", "Overdue"]} onPick={() => {}} />);
    const trigger = document.querySelector("[data-slot=combobox-trigger]") as HTMLElement;
    let inTap: Element | null = null;
    trigger.addEventListener("click", () => queueMicrotask(() => (inTap = document.activeElement)));
    trigger.click();
    await sheet();
    expect(inTap).toBeInstanceOf(HTMLInputElement);
    // Every input it focuses on a phone is at least 16 px, so iOS never zooms the page for it.
    const sizes = [
      inTap as unknown as HTMLInputElement,
      ...document.querySelectorAll("[data-slot=combobox-content] input"),
    ].map((input) => Number.parseFloat(getComputedStyle(input as Element).fontSize));
    for (const size of sizes) expect(size).toBeGreaterThanOrEqual(16);
    await expect
      .poll(() => document.activeElement?.closest("[data-slot=combobox-content]"))
      .toBeTruthy();
  });

  it("has a history entry of its own: Back and Escape close it with focus on Filter, and a choice is made once the entry is gone", async () => {
    const picked: string[] = [];
    await render(<Filter items={["Active", "Overdue"]} onPick={(v) => picked.push(v)} />);
    const trigger = document.querySelector("[data-slot=combobox-trigger]") as HTMLElement;
    trigger.click();
    await sheet();
    await expect.poll(() => window.history.state?.ofrecordLayer).toBeTruthy();
    window.history.back();
    await gone();
    trigger.click();
    await sheet();
    await userEvent.keyboard("{Escape}");
    await gone();
    await expect.poll(() => window.history.state?.ofrecordLayer).toBeUndefined();
    await expect.poll(() => document.activeElement).toBe(trigger);
    trigger.click();
    const popup = await sheet();
    (popup.querySelectorAll("[role=option]")[1] as HTMLElement).click();
    await expect.poll(() => picked).toEqual(["Overdue"]);
    // Made after the sheet's entry was popped: the entry under it is the page's.
    expect(window.history.state?.ofrecordLayer).toBeUndefined();
  });
});

/** A form's field picker, as a time zone's or a record's: its input in the field, no phoneSheet. */
const Picker = ({ onPick }: { onPick: (item: string) => void }) => {
  const [value, setValue] = useState<string | null>(null);
  return (
    <form style={{ padding: 16 }}>
      <label htmlFor="zone">Time zone</label>
      <Combobox
        items={["Europe/London", "America/New_York"]}
        value={value}
        onValueChange={(next: string | null) => {
          setValue(next);
          if (next) onPick(next);
        }}
      >
        <ComboboxInput id="zone" showTrigger={false} label="Time zone" placeholder="Choose one" />
        <ComboboxContent>
          <ComboboxList aria-label="Time zones">
            {(item: string) => (
              <ComboboxItem key={item} value={item}>
                {item}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </form>
  );
};

describe("a form's combobox on a phone", () => {
  it("is a sheet by default: the field shows the value at 44 px, and the sheet holds the input at its top", async () => {
    const picked: string[] = [];
    await render(<Picker onPick={(v) => picked.push(v)} />);
    // The field is a control, not an input under the sheet and the keyboard.
    expect(document.querySelector("form input:not([aria-hidden])")).toBeNull();
    const field = document.getElementById("zone") as HTMLElement;
    expect(field.getAttribute("data-slot")).toBe("combobox-field-trigger");
    expect(field.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    expect(field.textContent).toBe("");
    field.click();
    const popup = await sheet();
    await expect
      .poll(() => {
        const box = popup.getBoundingClientRect();
        return [Math.round(box.left), Math.round(box.width), Math.round(box.bottom)];
      })
      .toEqual([0, window.innerWidth, window.innerHeight]);
    await expect.poll(() => window.history.state?.ofrecordLayer).toBeTruthy();
    const input = popup.querySelector("input") as HTMLInputElement;
    expect(input.getAttribute("aria-label")).toBe("Time zone");
    // At the sheet's top, above its options.
    const first = popup.querySelector("[role=option]") as HTMLElement;
    expect(input.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      first.getBoundingClientRect().top,
    );
    input.focus();
    await userEvent.keyboard("New");
    await expect.poll(() => popup.querySelectorAll("[role=option]").length).toBe(1);
    (popup.querySelector("[role=option]") as HTMLElement).click();
    await expect.poll(() => picked).toEqual(["America/New_York"]);
    await gone();
    expect(window.history.state?.ofrecordLayer).toBeUndefined();
    await expect.poll(() => field.textContent).toBe("America/New_York");
  });

  it("shows a field's chosen chips above its search in the sheet (review M3)", async () => {
    await render(
      <Combobox multiple items={NAMES} defaultValue={NAMES.slice(0, 2)}>
        <ComboboxChips>
          <ComboboxValue>
            {(values: string[]) => (
              <>
                {values.map((name) => (
                  <ComboboxChip key={name} removeLabel={`Remove ${name}`}>
                    {name}
                  </ComboboxChip>
                ))}
                <ComboboxChipsInput aria-label="References" />
              </>
            )}
          </ComboboxValue>
        </ComboboxChips>
        <ComboboxContent>
          <ComboboxList aria-label="References">
            {(item: string) => (
              <ComboboxItem key={item} value={item}>
                {item}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>,
    );
    (document.querySelector("[data-slot=combobox-chip-trigger]") as HTMLElement).click();
    const popup = await sheet();
    const chips = [...popup.querySelectorAll("[data-slot=combobox-chip]")].map(
      (c) => c.textContent,
    );
    expect(chips).toEqual(NAMES.slice(0, 2));
    // The chosen first, then the search, at the sheet's top, which fills the screen.
    const search = popup.querySelector("input") as HTMLInputElement;
    const lastChip = popup.querySelectorAll("[data-slot=combobox-chip]")[1] as HTMLElement;
    expect(
      lastChip.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expect.poll(() => Math.round(popup.getBoundingClientRect().top)).toBe(0);
  });

  it("keeps a combobox anchored with phoneSheet off", async () => {
    await render(
      <Combobox phoneSheet={false} items={["Active"]}>
        <ComboboxInput aria-label="State" showTrigger={false} />
        <ComboboxContent>
          <ComboboxList>
            {(item: string) => (
              <ComboboxItem key={item} value={item}>
                {item}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>,
    );
    expect(document.querySelector("input[aria-label=State]")).toBeTruthy();
  });
});

// An option's height keys to the pointer, as a menu item's does: a tablet taps a combobox's popup
// options as a phone taps its sheet's, and reads them at the desktop's 14 px (PH-3, VS-2).
describe("a combobox under a coarse pointer at a tablet's width", () => {
  afterEach(() => page.viewport(PHONE, 844));

  it("is a popup, not a sheet, its options 44 px and read at 14 px", async () => {
    await pointerAt("coarse", TABLET);
    await render(
      <Combobox items={["Active", "Closed", "Draft"]}>
        <ComboboxInput aria-label="State" showTrigger={false} />
        <ComboboxContent>
          <ComboboxList aria-label="States">
            {(item: string) => (
              <ComboboxItem key={item} value={item}>
                {item}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>,
    );
    (document.querySelector("input[aria-label=State]") as HTMLInputElement).focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(() => document.querySelectorAll("[role=option]").length).toBe(3);
    await settled();
    const content = document.querySelector("[data-slot=combobox-content]") as HTMLElement;
    // Anchored under its field, not a sheet over the whole screen.
    expect(content.getBoundingClientRect().height).toBeLessThan(window.innerHeight / 2);
    for (const option of document.querySelectorAll<HTMLElement>("[role=option]")) {
      expect(option.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
      expect(getComputedStyle(option).fontSize).toBe("14px");
    }
  });
});
