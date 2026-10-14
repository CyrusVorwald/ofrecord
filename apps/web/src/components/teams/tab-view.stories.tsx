import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import { TabView } from "./tab-view";

const meta = {
  title: "Teams/Tab",
  component: TabView,
  parameters: { layout: "fullscreen" },
  args: { state: { kind: "opening" }, onRetry: fn() },
} satisfies Meta<typeof TabView>;
export default meta;
type Story = StoryObj<typeof meta>;

/** While Teams signs the person in: one quiet line. */
export const Opening: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Opening OfRecord…");
  },
};

/** Opened outside Teams: what the page is, and OfRecord itself. */
export const Outside: Story = {
  args: { state: { kind: "outside" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("link", { name: "Open OfRecord" })).toHaveAttribute(
      "href",
      "/work",
    );
  },
};

/** Teams knows the person, OfRecord has not seen them sign in through it yet. */
export const NotSignedInYet: Story = {
  args: {
    state: {
      kind: "unknown",
      message:
        "Sign in to OfRecord once in your browser with your Microsoft account, then open OfRecord in Teams again.",
    },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("link", { name: "Sign in to OfRecord" })).toHaveAttribute(
      "target",
      "_blank",
    );
  },
};

/** A sign-in that failed: why, and Try again. */
export const Failed: Story = {
  args: { state: { kind: "failed" } },
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      "OfRecord could not sign you in from Teams.",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Try again" }));
    await expect(args.onRetry).toHaveBeenCalled();
  },
};
