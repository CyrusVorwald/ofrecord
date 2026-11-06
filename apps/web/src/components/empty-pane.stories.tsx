import type { Meta, StoryObj } from "@storybook/react-vite";
import { InboxIcon, ListChecksIcon } from "lucide-react";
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

/** The glyph as drawn: 96 px square, the same in every pane. */
const glyphIsDrawnAt96 = async (canvasElement: HTMLElement) => {
  const glyph = canvasElement.querySelector("[data-slot=empty-icon] svg")?.getBoundingClientRect();
  await expect([glyph?.width, glyph?.height]).toEqual([96, 96]);
};

/** The Inbox's pane with nothing chosen: its glyph and how many groups are unread. */
export const Inbox: StoryObj = {
  render: () => <EmptyPane icon={InboxIcon} title="3 unread notices" />,
  play: async ({ canvasElement, canvas }) => {
    await expect(canvas.getByText("3 unread notices")).toBeVisible();
    await glyphIsDrawnAt96(canvasElement);
  },
};

/** My work's pane with nothing chosen: its own glyph, the same size as the Inbox's. */
export const MyWork: StoryObj = {
  name: "My work",
  render: () => <EmptyPane icon={ListChecksIcon} title="2 waiting on you" />,
  play: async ({ canvasElement, canvas }) => {
    await expect(canvas.getByText("2 waiting on you")).toBeVisible();
    await glyphIsDrawnAt96(canvasElement);
  },
};
