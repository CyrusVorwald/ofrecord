import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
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

/** In a list's one-line cell, the glyph is a button named by the word, which a press shows. */
export const InACell: Story = {
  args: { type: "phone", value: ["call me"], compact: true },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Not a phone number" }));
    const word = await within(document.body).findByText("Not a phone number");
    await waitFor(() => expect(word).toBeVisible());
  },
};

/** A sound value is not marked. */
export const Sound: Story = {
  args: { value: ["ada@example.org"] },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.textContent).toBe("");
  },
};
