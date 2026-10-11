import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import { ProcessChoice } from "./process-choice";

const meta = {
  title: "Process choice",
  component: ProcessChoice,
  args: {
    projectSlug: "subrecipients",
    processes: [
      { id: "p1", name: "Subaward monitoring", slug: "subaward-monitoring" },
      { id: "p2", name: "Single audit follow-up", slug: "single-audit-follow-up" },
    ],
  },
} satisfies Meta<typeof ProcessChoice>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Each process by name, a link to the new case page under it; j moves to the next from the page. */
export const Default: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 1, name: "New case" })).toBeVisible();
    const year = canvas.getByRole("link", { name: "Single audit follow-up" });
    await expect(year).toHaveAttribute(
      "href",
      "/projects/subrecipients/cases/new?process=single-audit-follow-up",
    );
    await userEvent.keyboard("j");
    await userEvent.keyboard("j");
    await expect(year).toHaveFocus();
  },
};

/** On a phone each choice is a 44 px target. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    const link = canvas.getByRole("link", { name: "Subaward monitoring" });
    await expect(link.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  },
};
