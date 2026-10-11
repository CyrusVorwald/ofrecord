import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { AssignmentList } from "@/components/assignment-list";
import { Toaster } from "@/components/toaster";
import { assignmentRow, caseQueries, projectsQuery } from "@/testing/stories";

// Selecting rows of My work and acting on all of them (docs/client-architecture.md, Selection and
// bulk actions).

const rows = [
  assignmentRow(32),
  assignmentRow(33),
  assignmentRow(34, { overdue: true, due_at: "2026-09-30T09:00:00.000Z" }),
];

const meta = {
  title: "Selection/Selection bar",
  component: AssignmentList,
  parameters: { layout: "fullscreen", queries: [projectsQuery(), ...caseQueries()] },
  args: { rows },
  decorators: [
    (Story) => (
      <main className="flex min-h-svh flex-col">
        <Story />
        <Toaster />
      </main>
    ),
  ],
} satisfies Meta<typeof AssignmentList>;
export default meta;
type Story = StoryObj<typeof meta>;

const wide = { viewport: { value: "wide" } };
const bar = () => within(screen.getByRole("region", { name: "Selected rows" }));

/**
 * X selects the current row and Shift with J extends to the next; the bar says how many, offers
 * what applies to all, and Escape clears it.
 */
export const SelectionBar: Story = {
  name: "Selection bar",
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    (document.activeElement as HTMLElement | null)?.blur();
    await expect(screen.queryByRole("region", { name: "Selected rows" })).toBeNull();
    await userEvent.keyboard("j");
    await userEvent.keyboard("x");
    await userEvent.keyboard("{Shift>}J{/Shift}");
    await expect(await screen.findByText("2 selected")).toBeVisible();
    await expect(canvas.getByRole("checkbox", { name: /^Select Case 32/ })).toBeChecked();
    await expect(canvas.getByRole("checkbox", { name: /^Select Case 33/ })).toBeChecked();
    await expect(canvas.getByRole("checkbox", { name: /^Select Case 34/ })).not.toBeChecked();
    const names = bar()
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent);
    await expect(names).toEqual(["Copy links", "Decide on 2…D", "Clear the selection"]);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Selected rows" })).toBeNull());
  },
};
