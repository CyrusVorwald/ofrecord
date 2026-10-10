import { toast } from "@ofrecord/ui/components/toast";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import { say } from "@/lib/toasts";
import { Toaster } from "./toaster";

/** Says each line once the story shows, the newest last. */
function Saying({ lines }: { lines: { title: string; undo?: () => void }[] }) {
  useEffect(() => {
    for (const { title, undo } of lines) say(title, undo ? { undo } : {});
  }, [lines]);
  return <Toaster />;
}

const meta = {
  title: "Toasts",
  // Each story closes what it said, so the next starts empty: no id closes every toast.
  beforeEach: () => () => toast.close(undefined as unknown as string),
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const region = () => within(document.body).getByRole("region", { name: "Notifications" });

/** A change said with nothing to undo: "Link copied", with Dismiss. */
export const Said: Story = {
  render: () => <Saying lines={[{ title: "Link copied" }]} />,
  play: async () => {
    const toast = await within(region()).findByRole("dialog", { name: "Link copied" });
    await expect(within(toast).queryByRole("button", { name: "Undo" })).toBeNull();
    // Read only once the toast has focus or is hovered, so it never interrupts (Base UI).
    await expect(toast.querySelector("[data-slot=toast-close]")).toHaveAttribute(
      "aria-label",
      "Dismiss",
    );
  },
};

const undo = fn();

/** A reversible change, with Undo, which closes the toast as it undoes. */
export const WithUndo: Story = {
  name: "With undo",
  render: () => <Saying lines={[{ title: "Comment deleted", undo }]} />,
  play: async ({ userEvent }) => {
    undo.mockClear();
    const toast = await within(region()).findByRole("dialog", { name: "Comment deleted" });
    await userEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await expect(undo).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(within(region()).queryByRole("dialog", { name: "Comment deleted" })).toBeNull(),
    );
  },
};

/** Several at once stack, the newest in front. */
export const Stacked: Story = {
  render: () => (
    <Saying
      lines={[
        { title: "Link copied" },
        { title: "View deleted", undo: () => {} },
        { title: "Snoozed Case 12 until tomorrow, 09:00.", undo: () => {} },
      ]}
    />
  ),
  play: async () => {
    await waitFor(() => expect(within(region()).getAllByRole("dialog")).toHaveLength(3));
  },
};
