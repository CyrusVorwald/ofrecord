import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { mockApi, never, previews, storyCase } from "@/testing/stories";
import { ReconfirmButton } from "./reconfirm-button";

const meta = {
  title: "Case/Reconfirm",
  component: ReconfirmButton,
  args: { detail: storyCase(), decisionId: "0190a000-0000-7000-8000-000000000d01" },
  beforeEach: () => mockApi([previews, [/POST .*\/reconfirm$/, never]]),
} satisfies Meta<typeof ReconfirmButton>;
export default meta;
type Story = StoryObj<typeof meta>;

/** One press, no reason, with the server's confirmation read with the button. */
export const Ready: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Sentinel confirm reconfirm.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Reconfirm" })).toHaveAccessibleDescription(
      "Sentinel confirm reconfirm.",
    );
  },
};

export const Sending: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Reconfirm" }));
    await expect(canvas.getByRole("button", { name: "Sending" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
  },
};
