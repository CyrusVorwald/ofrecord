import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import { HiddenByFilters } from "./hidden-by-filters";

const meta = {
  title: "Hidden by filters",
  component: HiddenByFilters,
  args: { count: 6, noun: ["case", "cases"], onClear: fn() },
  decorators: [
    (Story) => (
      <div className="w-2xl border">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof HiddenByFilters>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Six cases the filters hide, and Clear filters, which shows them. */
export const Several: Story = {
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByText("6 cases")).toBeVisible();
    await expect(canvas.getByText("hidden by filters", { exact: false })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Clear filters" }));
    await expect(args.onClear).toHaveBeenCalledOnce();
  },
};

/** One, in the singular. */
export const One: Story = {
  args: { count: 1, noun: ["notice", "notices"] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("1 notice")).toBeVisible();
  },
};

/** None hidden: nothing shows. */
export const None: Story = {
  args: { count: 0 },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("p")).toBeNull();
  },
};

/** A search in Active finds two more cases in other states: said beside, with Show all (RL-19). */
export const MoreOutsideTheView: Story = {
  args: { count: 0, beyond: { count: 2, where: "Active", onShowAll: fn() } },
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByText("2 more")).toBeVisible();
    await expect(canvas.getByText("outside Active", { exact: false })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Clear filters" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Show all" }));
    await expect(args.beyond?.onShowAll).toHaveBeenCalledOnce();
  },
};

/** Both: what the added filters hide, and what lies outside the View. */
export const HiddenAndOutside: Story = {
  args: { count: 3, beyond: { count: 2, where: "Active", onShowAll: fn() } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("3 cases")).toBeVisible();
    await expect(canvas.getByText("2 more")).toBeVisible();
  },
};
