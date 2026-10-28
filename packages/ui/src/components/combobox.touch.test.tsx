import { describe, expect, it } from "vitest";
import { render } from "../testing/render.tsx";
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxValue,
} from "./combobox.tsx";

const NAMES = ["Budget", "Legal review", "Finance", "Procurement"];

/** The remove button a tap at (x, y) lands on, if any. */
const tapped = (x: number, y: number) =>
  document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-slot=combobox-chip-remove]") ?? null;

/**
 * Where a tap near `button` lands wrongly: 5 px past each edge must still be it (a 44 px area round
 * its 32 px box), and 7 px past its right and bottom, the gap before the next chip, row, or the
 * field, must be no remove button at all.
 */
function misses(button: HTMLElement): string[] {
  const box = button.getBoundingClientRect();
  const [midX, midY] = [box.x + box.width / 2, box.y + box.height / 2];
  const inside = [
    [box.left - 5, midY],
    [box.right + 5, midY],
    [midX, box.top - 5],
    [midX, box.bottom + 5],
  ];
  const outside = [
    [box.right + 7, midY],
    [midX, box.bottom + 7],
  ];
  const at = ([x, y]: number[]) => `${(x as number) - box.left},${(y as number) - box.top}`;
  return [
    ...inside.filter(([x, y]) => tapped(x as number, y as number) !== button).map(at),
    ...outside.filter(([x, y]) => tapped(x as number, y as number) !== null).map(at),
  ].map((point) => `${button.getAttribute("aria-label")} at ${point}`);
}

describe("a chip on a phone", () => {
  it("is 32 px with its X, whose 44 px area reaches no neighbour, the field or another X", async () => {
    await render(
      <Combobox multiple items={NAMES} defaultValue={NAMES}>
        <ComboboxChips className="w-56">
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
    expect(buttons.flatMap(misses)).toEqual([]);
  });

  it("names its remove button whenever it shows one (checked by tsc)", () => {
    // @ts-expect-error a chip with a remove button names it
    const unnamed = <ComboboxChip>Budget</ComboboxChip>;
    const plain = <ComboboxChip showRemove={false}>Budget</ComboboxChip>;
    expect([unnamed, plain]).toHaveLength(2);
  });
});
