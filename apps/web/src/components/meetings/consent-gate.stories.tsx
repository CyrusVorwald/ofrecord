import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor, within } from "storybook/test";
import { settled } from "@/testing/stability";
import { ConsentGate } from "./capture-bar";
import type { Capture } from "./use-capture";

/** A capture asking the gate's question, its answers recorded by the stubs. */
const asking = (
  action: "confirm" | "override",
): Pick<Capture, "phase" | "start" | "resume" | "cancelAsk"> => ({
  phase: {
    kind: "asking",
    mode: "start",
    ask: {
      status: "ask",
      action,
      rules: [{ id: "outside-attendees", version: 1 }],
      findings: ["2 people from outside your organization invited."],
    },
  },
  start: fn(),
  resume: fn(),
  cancelAsk: fn(),
});

const meta = {
  title: "Meetings/Consent gate",
  component: ConsentGate,
  args: { capture: asking("confirm") },
} satisfies Meta<typeof ConsentGate>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A confirm: what the rules found, and Capture or Don't capture. */
export const Confirm: Story = {
  play: async ({ args, userEvent }) => {
    const dialog = await settled(await within(document.body).findByRole("alertdialog"));
    await expect(dialog.getByText("Confirm before capturing")).toBeVisible();
    await expect(
      dialog.getByText("2 people from outside your organization invited."),
    ).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Capture" }));
    await expect(args.capture.start).toHaveBeenCalledWith(true);
  },
};

/** An override: the organization's rules say not to; continue only if everyone agreed. */
export const Override: Story = {
  args: { capture: asking("override") },
  play: async ({ args, userEvent }) => {
    const dialog = within(await within(document.body).findByRole("alertdialog"));
    await waitFor(() =>
      expect(
        dialog.getByText("Your organization's rules say not to capture this meeting"),
      ).toBeVisible(),
    );
    await expect(
      dialog.getByText("Only continue if everyone in the meeting has agreed to be transcribed."),
    ).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Don't capture" }));
    await expect(args.capture.cancelAsk).toHaveBeenCalled();
    await expect(dialog.getByRole("button", { name: "Override and capture" })).toBeVisible();
  },
};
