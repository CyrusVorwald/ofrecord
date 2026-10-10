import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { PageLoading } from "./page-loading";

const meta = { title: "Page loading", component: PageLoading } satisfies Meta<typeof PageLoading>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * A page read for more than 300 ms: the thin bar along the top of the screen, a busy progress bar
 * by its name, shown for at least 500 ms. Nothing shows for a faster read.
 */
export const DelayedLoader: Story = {
  name: "Delayed loader",
  play: async ({ canvasElement }) => {
    const bar = within(canvasElement).getByRole("progressbar", { name: "Loading the page" });
    await expect(bar).toBeVisible();
    await expect(bar).not.toHaveAttribute("aria-valuenow");
  },
};
