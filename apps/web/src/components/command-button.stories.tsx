import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { offline } from "@/testing/stories";
import { CommandButton } from "./command-button";

const meta = {
  title: "Command button",
  component: CommandButton,
  args: { pending: false, children: "Approve" },
} satisfies Meta<typeof CommandButton>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Ready: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Approve" })).toBeEnabled();
  },
};

/** At once: the label says so, and it cannot be pressed again; after 300 ms, a spinner. */
export const Sending: Story = {
  args: { pending: true },
  play: async ({ canvas, canvasElement }) => {
    const button = canvas.getByRole("button", { name: "Sending" });
    await expect(button).toHaveAttribute("aria-busy", "true");
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await waitFor(() =>
      expect(canvasElement.querySelector('[data-slot="spinner"]')).not.toBeNull(),
    );
  },
};

export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Approve" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  },
};
