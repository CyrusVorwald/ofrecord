import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { AssignmentList } from "@/components/assignment-list";
import { PALETTE_KEY } from "@/components/shell/command-palette";
import { Toaster } from "@/components/toaster";
import { commandResult, json } from "@/testing/fixtures";
import {
  assignmentRow,
  caseQueries,
  commandApi,
  never,
  posted,
  projectsQuery,
  storyCase,
  wide,
} from "@/testing/stories";

// Selecting rows of My work and acting on all of them (docs/client-architecture.md, Selection and
// bulk actions).

const rows = [
  assignmentRow(32, { claimable: true }),
  assignmentRow(33, { claimable: true }),
  assignmentRow(34, { overdue: true, due_at: "2026-09-30T09:00:00.000Z" }),
];

const meta = {
  title: "Selection/Selection bar",
  component: AssignmentList,
  parameters: { layout: "fullscreen", queries: [projectsQuery(), ...caseQueries()] },
  args: { rows },
  beforeEach: commandApi(never, () => json(200, commandResult(storyCase()))),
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

const bar = () => within(screen.getByRole("region", { name: "Selected rows" }));
const selected = (canvas: ReturnType<typeof within>) =>
  canvas.getAllByRole("link").map((link: HTMLElement) => link.hasAttribute("data-selected"));

/**
 * X selects the current row, with no bar for one; Shift with J extends to the next, and the bar
 * says how many and offers what applies to all; Escape clears it.
 */
export const SelectionBar: Story = {
  name: "Selection bar",
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    (document.activeElement as HTMLElement | null)?.blur();
    await expect(screen.queryByRole("region", { name: "Selected rows" })).toBeNull();
    await userEvent.keyboard("j");
    await userEvent.keyboard("x");
    await expect(selected(canvas)).toEqual([true, false, false]);
    await expect(screen.queryByRole("region", { name: "Selected rows" })).toBeNull();
    await userEvent.keyboard("{Shift>}J{/Shift}");
    await expect(await screen.findByText("2 selected")).toBeVisible();
    await expect(selected(canvas)).toEqual([true, true, false]);
    const names = bar()
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent);
    // Release applies to none of these, so it shows disabled with why rather than leaving.
    await expect(names).toEqual([
      "Assign to meI",
      "Unassign me",
      "Decide on 2…D",
      `Actions${PALETTE_KEY.display}`,
      "Clear the selection",
    ]);
    await expect(bar().getByRole("button", { name: /^Unassign/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    // The count, the actions, and Clear, set apart by shadcn's vertical separators.
    const separators = bar().getAllByRole("separator");
    await expect(separators).toHaveLength(2);
    for (const separator of separators)
      await expect(separator).toHaveAttribute("aria-orientation", "vertical");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Selected rows" })).toBeNull());
    await expect(selected(canvas)).toEqual([false, false, false]);
  },
};

/**
 * Taking every row: the one no pool holds is left, said in one toast with why; the selection stays
 * as it was, as Linear's does.
 */
export const BulkTakeResults: Story = {
  name: "Bulk take results",
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("j");
    await userEvent.keyboard("{Meta>}a{/Meta}");
    await expect(await screen.findByText("3 selected")).toBeVisible();
    const take = bar().getByRole("button", { name: /^Assign/ });
    await expect(take).toHaveAccessibleDescription(
      "2 of 3. Case 34 is not one you may assign to yourself.",
    );
    await userEvent.click(take);
    await within(screen.getByRole("region", { name: "Notifications" })).findByRole("dialog", {
      name: "Assigned 2 cases to you. 1 could not be assigned to you: Case 34 is not one you may assign to yourself.",
    });
    await expect(posted).toHaveLength(2);
    await expect(selected(canvas)).toEqual([true, true, true]);
  },
};
