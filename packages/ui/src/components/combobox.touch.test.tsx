import { describe, expect, it } from "vitest";
import { render } from "../testing/render.tsx";
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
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
