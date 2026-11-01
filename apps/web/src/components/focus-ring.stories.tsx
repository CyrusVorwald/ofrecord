import { Button } from "@ofrecord/ui/components/button";
import { Checkbox } from "@ofrecord/ui/components/checkbox";
import {
  Combobox,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "@ofrecord/ui/components/combobox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { Input } from "@ofrecord/ui/components/input";
import { InputGroup, InputGroupInput } from "@ofrecord/ui/components/input-group";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, userEvent, waitFor } from "storybook/test";
import { rowLink } from "./list-rows";

/**
 * The focus ring as drawn, not the token (AX-3, AX-15): each kind of control, focused, in both
 * themes, keeps 3:1 against what lies beside its ring. `prefers-contrast: more` is held by
 * `contrast.test.ts`. Reduced motion, which stories run under, removes the button's transition, so
 * a read after focus sees the settled colour.
 */
function Controls() {
  return (
    <div className="flex flex-col items-start gap-3 p-4">
      <Button data-testid="button">Button</Button>
      <Input data-testid="input" aria-label="Plain field" />
      <NativeSelect data-testid="select" aria-label="Choice">
        <NativeSelectOption value="a">A</NativeSelectOption>
      </NativeSelect>
      <Checkbox data-testid="checkbox" aria-label="Tick" />
      <a data-testid="row" href="#row" className={`block w-64 ${rowLink}`}>
        Row
      </a>
      <Input data-testid="invalid" aria-label="Wrong field" aria-invalid />
      <InputGroup data-testid="invalid-group">
        <InputGroupInput aria-label="Wrong grouped field" aria-invalid />
      </InputGroup>
      <Combobox multiple items={[]}>
        <ComboboxChips data-testid="invalid-chips">
          <ComboboxChipsInput aria-label="Wrong chips" aria-invalid />
        </ComboboxChips>
      </Combobox>
      <a data-testid="plain" href="#plain">
        Plain link
      </a>
      <Button data-testid="small" size="sm">
        Small
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline">Menu</Button>} />
        <DropdownMenuContent>
          <DropdownMenuItem>Item</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

const meta = { component: Controls } satisfies Meta<typeof Controls>;
export default meta;
type Story = StoryObj<typeof meta>;

type Rgb = [number, number, number];

/** A CSS colour of any space, at its alpha, painted over `under`, as the browser paints it. */
function painted(colour: string, under: Rgb): Rgb {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("No canvas here.");
  ctx.fillStyle = `rgb(${under.join(" ")})`;
  ctx.fillRect(0, 0, 1, 1);
  ctx.fillStyle = colour;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return [r as number, g as number, b as number];
}

const luminance = (rgb: Rgb) => {
  const [r, g, b] = rgb.map((byte) => {
    const v = byte / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

/** The shadow a ring draws out of a computed `box-shadow`: the one with a spread. */
function ringOf(el: Element) {
  for (const shadow of getComputedStyle(el).boxShadow.split(/,(?![^(]*\))/)) {
    const m = /^\s*(.+?) -?[\d.]+px -?[\d.]+px -?[\d.]+px (-?[\d.]+)px( inset)?\s*$/.exec(shadow);
    if (m && Number(m[2]) > 0) return { colour: m[1] as string, inset: m[3] !== undefined };
  }
  throw new Error(
    `${el.getAttribute("data-testid")} draws no ring: ${getComputedStyle(el).boxShadow}`,
  );
}

/** What the ring lies against: inside the control, its own fill; outside it, the page. */
function surfaceOf(el: Element, inset: boolean) {
  const page = painted(getComputedStyle(document.body).backgroundColor, [255, 255, 255]);
  return inset ? painted(getComputedStyle(el).backgroundColor, page) : page;
}

const expectRings = async (canvas: HTMLElement) => {
  const measure = async (
    id: string,
    read: (el: HTMLElement) => { colour: string; inset: boolean },
  ) => {
    const el = canvas.querySelector<HTMLElement>(`[data-testid="${id}"]`) as HTMLElement;
    el.focus();
    await expect(el).toHaveFocus();
    const { colour, inset } = read(el);
    const surface = surfaceOf(el, inset);
    return [id, contrast(painted(colour, surface), surface)] as const;
  };
  const rings = [];
  // A group draws the ring of the field inside it.
  const group = canvas.querySelector('[data-testid="invalid-group"]') as HTMLElement;
  (group.querySelector("input") as HTMLElement).focus();
  const grouped = ringOf(group);
  const beside = surfaceOf(group, grouped.inset);
  rings.push(["invalid-group", contrast(painted(grouped.colour, beside), beside)] as const);
  for (const id of ["button", "input", "select", "checkbox", "row", "invalid"])
    rings.push(await measure(id, ringOf));
  const chips = canvas.querySelector('[data-testid="invalid-chips"]') as HTMLElement;
  (chips.querySelector("input") as HTMLElement).focus();
  const chipRing = ringOf(chips);
  const chipBeside = surfaceOf(chips, chipRing.inset);
  rings.push([
    "invalid-chips",
    contrast(painted(chipRing.colour, chipBeside), chipBeside),
  ] as const);
  // A plain link draws the browser's outline, in the colour theme.css's base layer sets.
  rings.push(
    await measure("plain", (el) => ({ colour: getComputedStyle(el).outlineColor, inset: false })),
  );
  await expect(
    getComputedStyle(canvas.querySelector('[data-testid="plain"]') as Element).outlineStyle,
  ).not.toBe("none");
  await expect(rings.filter(([, ratio]) => ratio < 3)).toEqual([]);
};

export const RingsInLight: Story = {
  globals: { theme: "light" },
  play: ({ canvasElement }) => expectRings(canvasElement),
};

export const RingsInDark: Story = {
  globals: { theme: "dark" },
  play: ({ canvasElement }) => expectRings(canvasElement),
};

/** Named type and radii (VS-2, VS-3): a small button at 14 on 8; a menu, at 12. */
export const SmallButtonAndMenuSizes: Story = {
  globals: { viewport: { value: "wide" } },
  play: async ({ canvasElement, canvas }) => {
    const small = getComputedStyle(canvasElement.querySelector('[data-testid="small"]') as Element);
    await expect([small.fontSize, small.borderTopLeftRadius]).toEqual(["14px", "8px"]);
    await userEvent.click(canvas.getByRole("button", { name: "Menu" }));
    const menu = await screen.findByRole("menu");
    await expect(getComputedStyle(menu).borderTopLeftRadius).toBe("12px");
  },
};

/**
 * A menu's own search opens focused every time, by pointer too, so a ring there says nothing the
 * caret and the highlighted row do not: it draws none, as Linear's and as upstream's `ring-0` means.
 */
export const MenuSearchDrawsNoRing: StoryObj = {
  render: () => (
    <Combobox items={["One"]}>
      <ComboboxTrigger aria-label="Filter" render={<Button variant="outline">Filter</Button>} />
      <ComboboxContent aria-label="Filter">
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
  ),
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("combobox"));
    const search = await screen.findByRole("combobox", { name: "Filter by" });
    await waitFor(() => expect(search).toHaveFocus());
    const group = search.closest('[data-slot="input-group"]') as Element;
    await expect(() => ringOf(group)).toThrow("draws no ring");
  },
};
