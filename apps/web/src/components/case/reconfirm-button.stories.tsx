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

/** Presses Reconfirm once its confirmation shows. */
const reconfirm = async ({ canvas, userEvent }: Parameters<NonNullable<Story["play"]>>[0]) => {
  await canvas.findByText("Sentinel confirm reconfirm.");
  await userEvent.click(canvas.getByRole("button", { name: "Reconfirm" }));
};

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
  play: async (context) => {
    await reconfirm(context);
    await expect(context.canvas.getByRole("button", { name: "Sending" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
  },
};

/** Reconfirmed: the answer goes to the page, which announces it. */
export const Reconfirmed: Story = {
  beforeEach: () =>
    mockApi([previews, [/POST .*\/reconfirm$/, () => json(200, commandResult(storyCase()))]]),
  play: async (context) => {
    await reconfirm(context);
    await waitFor(() => expect(context.args.onDone).toHaveBeenCalledOnce());
  },
};

/** Every reconfirmation sent. */
const posted: unknown[] = [];
let release = () => {};

/** Never sent unseen: a press before its confirmation shows sends nothing, and one after sends. */
export const ReconfirmAsksFirst: Story = {
  name: "Reconfirm asks first",
  beforeEach: () => {
    posted.length = 0;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return mockApi([
      [
        previews[0],
        async (request, body) => {
          await gate;
          return previews[1](request, body);
        },
      ],
      [
        /POST .*\/reconfirm$/,
        (_request, body) => {
          posted.push(body);
          return never();
        },
      ],
    ]);
  },
  play: async (context) => {
    await context.userEvent.click(context.canvas.getByRole("button", { name: "Reconfirm" }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(posted).toEqual([]);
    release();
    await reconfirm(context);
    await waitFor(() => expect(posted).toHaveLength(1));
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
  play: async (context) => {
    const { args, canvas } = context;
    await reconfirm(context);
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
