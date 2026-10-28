import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { ValueFlaw } from "./value-flaw";

const meta = {
  title: "Records/Value flaw",
  component: ValueFlaw,
  args: { type: "email", value: ["ada@example.org", "not-an-email"] },
} satisfies Meta<typeof ValueFlaw>;
export default meta;
type Story = StoryObj<typeof meta>;

/** An email kept from before the check, marked by a glyph and the word under its value (5.2). */
export const NotAnAddress: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Not an email address")).toBeVisible();
  },
};

/** In a list's one-line cell, the glyph alone, the word its name. */
export const InACell: Story = {
  args: { type: "phone", value: ["call me"], compact: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Not a phone number")).toHaveClass("sr-only");
  },
};

/** A sound value is not marked. */
export const Sound: Story = {
  args: { value: ["ada@example.org"] },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.textContent).toBe("");
  },
};
