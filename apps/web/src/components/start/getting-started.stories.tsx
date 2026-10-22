import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { phone, wide } from "@/testing/stories";
import { GettingStarted } from "./getting-started";

const meta = {
  title: "Getting started",
  component: GettingStarted,
  parameters: { layout: "fullscreen" },
  args: {
    checklist: { project_slug: "purchasing", process: true, invited: false, case_started: false },
  },
} satisfies Meta<typeof GettingStarted>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * A new organization's first steps (CMP-5), ticked from what it has: the next step's button the
 * strong one, a later step's quiet, a step done with no button.
 */
export const HalfWay: Story = {
  name: "Half way",
  globals: wide,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("2 of 4 done. This goes away once your first case starts."),
    ).toBeVisible();
    const steps = canvas.getAllByRole("listitem");
    await expect(steps[0]).toHaveTextContent("Create a project, done");
    await expect(within(steps[0] as HTMLElement).queryByRole("link")).toBeNull();
    await expect(
      within(steps[2] as HTMLElement).getByRole("link", { name: "Invite people" }),
    ).toHaveAttribute("href", "/settings/members");
    await expect(
      within(steps[3] as HTMLElement).getByRole("link", { name: "New case" }),
    ).toHaveAttribute("href", "/projects/purchasing/cases/new");
  },
};

/** Nothing yet: only what can be done now offers a way. */
export const Fresh: Story = {
  globals: phone,
  args: { checklist: { project_slug: null, process: false, invited: false, case_started: false } },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("link").map((l) => l.textContent)).toEqual([
      "New project",
      "Invite people",
    ]);
  },
};
