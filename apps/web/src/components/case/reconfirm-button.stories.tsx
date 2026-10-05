import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor } from "storybook/test";
import { commandResult, failure, json } from "@/testing/fixtures";
import { mockApi, never, offline, previews, storyCase } from "@/testing/stories";
import { ReconfirmButton } from "./reconfirm-button";

const meta = {
  title: "Case/Reconfirm",
  component: ReconfirmButton,
  args: { detail: storyCase(), decisionId: "0190a000-0000-7000-8000-000000000d01", onDone: fn() },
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

/** Reconfirmed: the answer goes to the page, which announces it. */
export const Reconfirmed: Story = {
  beforeEach: () =>
    mockApi([previews, [/POST .*\/reconfirm$/, () => json(200, commandResult(storyCase()))]]),
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Reconfirm" }));
    await waitFor(() => expect(args.onDone).toHaveBeenCalledOnce());
  },
};

/** A refusal says why, under the button. */
export const Refused: Story = {
  beforeEach: () =>
    mockApi([
      previews,
      [
        /POST .*\/reconfirm$/,
        () =>
          json(
            422,
            failure("refused", "Sentinel the decision no longer needs it.", {
              refusal: { code: "not-needed", message: "Sentinel the decision no longer needs it." },
            }),
          ),
      ],
    ]),
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Reconfirm" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Sentinel the decision no longer needs it.",
    );
    await expect(args.onDone).not.toHaveBeenCalled();
  },
};

/** Offline, the button is disabled, says why once, and asks for no confirmation. */
export const Offline: Story = {
  beforeEach: () => {
    const online = offline();
    const restore = mockApi([]);
    return () => {
      online();
      restore();
    };
  },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("You are offline. Changes need a connection.")).toHaveLength(
      1,
    );
    const button = canvas.getByRole("button", { name: "Reconfirm" });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAccessibleDescription(
      /^\s*You are offline\. Changes need a connection\.$/,
    );
  },
};
