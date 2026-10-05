import { SidebarProvider } from "@ofrecord/ui/components/sidebar";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Link } from "@tanstack/react-router";
import { expect } from "storybook/test";
import { NewCaseLink } from "@/components/cases/new-case-link";
import { PageHeader } from "./page-header";

const meta = {
  title: "Shell/Page header",
  component: PageHeader,
  parameters: { layout: "fullscreen" },
  args: { crumbs: [{ label: "Purchasing" }, { label: "Cases" }] },
  decorators: [
    (Story) => (
      <SidebarProvider>
        <Story />
      </SidebarProvider>
    ),
  ],
} satisfies Meta<typeof PageHeader>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The case list's header for a reader who may start a case: New case ends the row. */
export const WithNewCase: Story = {
  name: "With new case",
  args: { actions: <NewCaseLink projectSlug="purchasing" header /> },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("link", { name: "New case" })).toHaveAttribute(
      "href",
      "/projects/purchasing/cases/new",
    );
  },
};

/** On a phone the link is its icon alone, at touch size, with the same name. */
export const WithNewCaseOnAPhone: Story = {
  name: "With new case, on a phone",
  args: { actions: <NewCaseLink projectSlug="purchasing" header /> },
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    const link = canvas.getByRole("link", { name: "New case" });
    await expect(link.getBoundingClientRect().height).toBe(44);
    await expect(link.getBoundingClientRect().width).toBe(44);
    // With no crumb to go back by, the trail is the page.
    await expect(canvas.getByText("Cases")).toBeVisible();
    await expect(canvas.getByText("Purchasing")).not.toBeVisible();
  },
};

/** On a phone the trail is its last link, the way back. */
export const TrailOnAPhone: Story = {
  name: "Trail on a phone",
  args: {
    crumbs: [
      { label: "Purchasing" },
      { label: "Cases", link: <Link to="/work" /> },
      { label: "Case 3" },
    ],
  },
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("link", { name: "Cases" })).toBeVisible();
    await expect(canvas.getByText("Purchasing")).not.toBeVisible();
    await expect(canvas.getByText("Case 3")).not.toBeVisible();
  },
};
