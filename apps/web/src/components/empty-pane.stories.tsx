import type { Meta, StoryObj } from "@storybook/react-vite";
import { InboxIcon } from "lucide-react";
import { expect } from "storybook/test";
import { EmptyPane } from "./empty-pane";

const meta = {
  title: "Empty pane",
  decorators: [
    (Story) => (
      <div className="flex h-96 w-lg border">
        <Story />
      </div>
    ),
  ],
} satisfies Meta;
export default meta;

/** The Inbox's pane with nothing chosen: its glyph and how many groups are unread. */
export const Inbox: StoryObj = {
  render: () => <EmptyPane icon={InboxIcon} title="3 unread notices" />,
  play: async ({ canvasElement, canvas }) => {
    await expect(canvas.getByText("3 unread notices")).toBeVisible();
    await expect(canvasElement.querySelector("[data-slot=empty-icon] svg")).toHaveClass("size-24");
  },
};
