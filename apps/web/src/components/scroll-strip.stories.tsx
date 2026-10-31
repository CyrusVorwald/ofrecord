import { ScrollStrip } from "@ofrecord/ui/components/scroll-strip";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, waitFor } from "storybook/test";
import { tabLink } from "@/components/tab-link";
import { phone } from "@/testing/stories";

const names = ["Requirements", "Evidence", "Brief", "Pages", "Context", "History", "Meetings"];

/** A strip of view tabs, as the views and the case's tabs draw one, its last chosen at first. */
function Strip() {
  const [chosen, setChosen] = useState(names.at(-1));
  return (
    <ScrollStrip render={<nav aria-label="Views" />} className="items-center gap-4 border-b">
      {names.map((name) => (
        <button
          key={name}
          type="button"
          aria-current={name === chosen ? "page" : undefined}
          onClick={() => setChosen(name)}
          className={`${tabLink} shrink-0`}
        >
          {name}
        </button>
      ))}
    </ScrollStrip>
  );
}

const meta = {
  title: "Shell/Scroll strip",
  component: Strip,
  globals: phone,
} satisfies Meta<typeof Strip>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * On a phone a strip wider than the screen scrolls within itself (CMP-12): the chosen tab is in
 * view as it shows, the edge with more past it fades, a tab reached by the keys shows whole, and
 * the page never scrolls sideways.
 */
export const OnAPhone: Story = {
  name: "On a phone",
  play: async ({ canvas, userEvent }) => {
    const strip = canvas.getByRole("navigation", { name: "Views" });
    const inside = (name: string) => {
      const box = canvas.getByRole("button", { name }).getBoundingClientRect();
      const frame = strip.getBoundingClientRect();
      return box.left >= frame.left && box.right <= frame.right;
    };
    await waitFor(() => expect(inside("Meetings")).toBe(true));
    await waitFor(() => expect(strip).toHaveAttribute("data-more-before", "true"));
    await expect(document.documentElement.scrollWidth).toBe(document.documentElement.clientWidth);
    await userEvent.click(canvas.getByRole("button", { name: "History" }));
    canvas.getByRole("button", { name: "Requirements" }).focus();
    await waitFor(() => expect(inside("Requirements")).toBe(true));
    await waitFor(() => expect(strip).toHaveAttribute("data-more-after", "true"));
  },
};

/**
 * A tap holds still (re-check minor 4): on touch the pointer leaves the strip before the tap's
 * click, so the press is held until its choice settles; a tab shown whole under the faded end is
 * chosen where it stands.
 */
export const TapHoldsStill: Story = {
  name: "A tap holds still",
  play: async ({ canvas }) => {
    const strip = canvas.getByRole("navigation", { name: "Views" });
    await waitFor(() => expect(strip).toHaveAttribute("data-more-before", "true"));
    const tab = canvas.getByRole("button", { name: "History" });
    const frame = strip.getBoundingClientRect();
    // History whole, 24 px inside the faded end, where the address's choice would move it clear.
    strip.scrollTo({
      left: strip.scrollLeft + tab.getBoundingClientRect().right - (frame.right - 24),
      behavior: "instant",
    });
    const was = strip.scrollLeft;
    const touch = { bubbles: true, pointerType: "touch" } as const;
    tab.dispatchEvent(new PointerEvent("pointerdown", touch));
    // The pointer leaves the strip (React hears a leave from `pointerout` to outside it).
    tab.dispatchEvent(new PointerEvent("pointerout", { ...touch, relatedTarget: document.body }));
    tab.click();
    await waitFor(() => expect(tab).toHaveAttribute("aria-current", "page"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect(strip.scrollLeft).toBe(was);
  },
};
