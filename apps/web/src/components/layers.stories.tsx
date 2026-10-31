import { Button } from "@ofrecord/ui/components/button";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, screen, userEvent, waitFor } from "storybook/test";
import { SidePanel } from "./layers";

/** A page with a side panel, as the assistant's on a phone, whose link moves the page. */
function Page() {
  const [open, setOpen] = useState(false);
  return (
    <div className="p-4">
      <Button onClick={() => setOpen(true)}>Ask</Button>
      <SidePanel open={open} onOpenChange={setOpen} title="Ask about Case 4">
        <a
          href="?tab=evidence"
          onClick={(event) => {
            // A router's navigation: a push with no layer's mark.
            event.preventDefault();
            window.history.pushState({ page: "evidence" }, "", "?tab=evidence");
          }}
        >
          Evidence: Desk quote
        </a>
      </SidePanel>
    </div>
  );
}

const meta = {
  title: "Layers/Side panel",
  component: Page,
  globals: { viewport: { value: "phone" } },
} satisfies Meta<typeof Page>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * On a phone a side panel's link closes it as it navigates, so the place it went is what shows,
 * and Back from there returns to the page, not to the panel (eow-d review).
 */
export const LinkClosesIt: Story = {
  name: "A link closes it on a phone",
  play: async ({ canvas }) => {
    const start = window.location.search;
    await userEvent.click(canvas.getByRole("button", { name: "Ask" }));
    const panel = await screen.findByRole("dialog", { name: "Ask about Case 4" });
    await userEvent.click(screen.getByRole("link", { name: "Evidence: Desk quote" }));
    await waitFor(() => expect(panel).not.toBeVisible());
    await expect(window.location.search).toBe("?tab=evidence");
    window.history.back();
    await waitFor(() => expect(window.location.search).toBe(start));
  },
};
