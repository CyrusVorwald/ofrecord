import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, waitFor } from "storybook/test";
import { ApiError } from "@/lib/api";
import { offline } from "@/testing/stories";
import { CommandButton } from "./command-button";

const meta = {
  title: "Command button",
  component: CommandButton,
  args: { write: { isPending: false }, children: "Approve" },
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
  args: { write: { isPending: true } },
  play: async ({ canvas, canvasElement }) => {
    const button = canvas.getByRole("button", { name: "Sending" });
    await expect(button).toHaveAttribute("aria-busy", "true");
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await waitFor(() =>
      expect(canvasElement.querySelector('[data-slot="spinner"]')).not.toBeNull(),
    );
  },
};

const refusal = new ApiError(409, {
  error: {
    code: "refused",
    message: "Sentinel this step was decided by someone else.",
    request_id: "0190a8f2-5c1e-7a3b-9d4e-2f6a8b0c1d3f",
  },
});

/**
 * Refused: the server's sentence shows under the button, which it describes, so the reader hears
 * why where they pressed; pressing again clears it (quality sweep R2-1).
 */
export const Refused: Story = {
  name: "Refused: a refused write shows its sentence under the button, described by it",
  render: function Refused(args) {
    const [error, setError] = useState<unknown>(refusal);
    return (
      // In a row, as a panel's acts stand: the sentence still lies under the button.
      <div className="flex gap-2">
        <CommandButton {...args} write={{ isPending: false, error, reset: () => setError(null) }}>
          Approve
        </CommandButton>
        <button type="button">Cancel</button>
      </div>
    );
  },
  play: async ({ canvas, userEvent }) => {
    const button = canvas.getByRole("button", { name: "Approve" });
    const alert = canvas.getByRole("alert");
    await expect(alert).toHaveTextContent("Sentinel this step was decided by someone else.");
    await expect(button).toHaveAccessibleDescription(/decided by someone else/);
    await expect(alert.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      button.getBoundingClientRect().bottom,
    );
    await userEvent.click(button);
    await expect(canvas.queryByRole("alert")).toBeNull();
    await expect(button).toHaveFocus();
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

/**
 * Its width holds as it turns to "Sending" and back, so what sits beside it never moves (ST-1,
 * review S7), and its text is only the label it shows.
 */
export const KeepsItsWidth: Story = {
  render: function Toggle(args) {
    const [pending, setPending] = useState(false);
    return (
      <div style={{ display: "flex", gap: 8 }}>
        <CommandButton {...args} write={{ isPending: pending }}>
          Save
        </CommandButton>
        <button type="button" onClick={() => setPending((was) => !was)}>
          Next
        </button>
      </div>
    );
  },
  play: async ({ canvas, userEvent }) => {
    const save = canvas.getByRole("button", { name: "Save" });
    const next = canvas.getByRole("button", { name: "Next" });
    await expect(save).toHaveTextContent(/^Save$/);
    const before = [save.getBoundingClientRect().width, next.getBoundingClientRect().left];
    await userEvent.click(next);
    await waitFor(() => expect(save).toHaveAttribute("aria-busy", "true"));
    await expect([save.getBoundingClientRect().width, next.getBoundingClientRect().left]).toEqual(
      before,
    );
    // Past 300 ms the spinner shows, inside the button's own edges, and still nothing moved.
    const spinner = await waitFor(() => {
      const found = save.querySelector<HTMLElement>('[data-slot="spinner"]');
      if (!found) throw new Error("No spinner yet");
      return found;
    });
    const [box, edge] = [spinner.getBoundingClientRect(), save.getBoundingClientRect()];
    await expect(box.left >= edge.left && box.right <= edge.right).toBe(true);
    await expect([save.getBoundingClientRect().width, next.getBoundingClientRect().left]).toEqual(
      before,
    );
  },
};
