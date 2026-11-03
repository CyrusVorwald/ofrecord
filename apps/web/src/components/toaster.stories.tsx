import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import { closeEveryToast, say } from "@/lib/toasts";
import { AppToaster } from "./toaster";

/** Says each line once the story shows, the newest last. */
function Saying({ lines }: { lines: { title: string; undo?: () => void }[] }) {
  useEffect(() => {
    for (const { title, undo } of lines) say(title, undo ? { undo } : {});
  }, [lines]);
  return <AppToaster />;
}

const meta = {
  // Also run at full motion, the layers' enter and exit with it (vitest.config.ts, "motion stories").
  tags: ["motion"],
  title: "Toasts",
  // Each story closes what it said, so the next starts empty.
  beforeEach: () => () => closeEveryToast(),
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
    // Its own toast names what it undid, as Linear's "Undo …" toast does.
    await expect(
      await within(region()).findByRole("dialog", { name: "Undone: Comment deleted" }),
    ).toBeVisible();
  },
};

/** From 768 px the toasts sit at the bottom right of the screen, as Linear's do. */
export const BottomRight: Story = {
  name: "Bottom right",
  globals: { viewport: { value: "wide" } },
  render: () => <Saying lines={[{ title: "Link copied" }]} />,
  play: async () => {
    const toast = await within(region()).findByRole("dialog", { name: "Link copied" });
    const box = toast.getBoundingClientRect();
    await expect(window.innerWidth - box.right).toBeLessThanOrEqual(32);
    await expect(window.innerHeight - box.bottom).toBeLessThanOrEqual(32);
  },
};

/** Several at once stack, the newest in front, and spread out under the pointer. */
export const Stacked: Story = {
  render: () => (
    <Saying
      lines={[
        { title: "Link copied" },
        { title: "View Mine deleted", undo: () => {} },
        { title: "Assigned 3 cases to you.", undo: () => {} },
      ]}
    />
  ),
  play: async ({ userEvent }) => {
    await waitFor(() => expect(within(region()).getAllByRole("dialog")).toHaveLength(3));
    // The pointer over the stack spreads it out, so each one's words and Undo can be read.
    const [oldest] = within(region()).getAllByRole("dialog");
    await userEvent.hover(oldest as HTMLElement);
    await waitFor(() =>
      expect(
        within(region())
          .getAllByRole("dialog")
          .every((toast) => toast.hasAttribute("data-expanded")),
      ).toBe(true),
    );
  },
};

/** While rows are selected, the toasts sit above the selection bar, so neither covers the other. */
export const AboveTheSelectionBar: Story = {
  name: "Above the selection bar",
  globals: { viewport: { value: "wide" } },
  beforeEach: () => {
    document.documentElement.dataset.rowsSelected = "";
    return () => {
      delete document.documentElement.dataset.rowsSelected;
    };
  },
  render: () => <Saying lines={[{ title: "Assigned 2 cases to you.", undo: () => {} }]} />,
  play: async () => {
    const toast = await within(region()).findByRole("dialog", { name: "Assigned 2 cases to you." });
    // The bar stands 58 px from the bottom from 768 px.
    await waitFor(() =>
      expect(window.innerHeight - toast.getBoundingClientRect().bottom).toBeGreaterThan(58),
    );
  },
};
