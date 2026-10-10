import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { AssignmentList } from "@/components/assignment-list";
import { Toaster } from "@/components/toaster";
import { json } from "@/testing/fixtures";
import { assignmentRow, caseQueries, mockApi, projectsQuery } from "@/testing/stories";

// Selecting rows of My work and acting on all of them (docs/client-architecture.md, Selection and
// bulk actions).

const rows = [
  assignmentRow(32),
  assignmentRow(33),
  assignmentRow(34, { overdue: true, due_at: "2026-09-30T09:00:00.000Z" }),
];

/** Every snooze and unsnooze a story sent: the path's last part, the assignment, and until when. */
const sent: { action: string; id: string; until: string | undefined }[] = [];

const meta = {
  title: "Selection/Selection bar",
  component: AssignmentList,
  parameters: { layout: "fullscreen", queries: [projectsQuery(), ...caseQueries()] },
  args: { rows },
  beforeEach: () => {
    sent.length = 0;
    mockApi([
      [
        /^POST \/api\/v1\/assignments\/[^/]+\/(snooze|unsnooze)$/,
        (request, body) => {
          const parts = new URL(request.url).pathname.split("/");
          sent.push({
            action: parts.at(-1) ?? "",
            id: parts.at(-2) ?? "",
            until: body.until as string | undefined,
          });
          return json(200, {
            assignment_id: parts.at(-2),
            snoozed_until: body.until ?? null,
            at_deadline: false,
          });
        },
      ],
    ]);
  },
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
    await expect(names).toEqual(["SnoozeH", "Copy links", "Decide on 2…D", "Clear the selection"]);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Selected rows" })).toBeNull());
  },
};

/**
 * Snoozing every row: the overdue one stays, said in one toast with why; the selection stays as it
 * was, as Linear's does, but for rows that leave the list; Undo unsnoozes the two that were
 * snoozed, and a toast says it was undone.
 */
export const BulkSnoozeResults: Story = {
  name: "Bulk snooze results",
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    for (const n of [32, 33, 34])
      await userEvent.click(
        canvas.getByRole("checkbox", { name: new RegExp(`^Select Case ${n}`) }),
      );
    await expect(await screen.findByText("3 selected")).toBeVisible();
    const snooze = bar().getByRole("button", { name: /^Snooze/ });
    await expect(snooze).toHaveAccessibleDescription(
      "2 of 3. Case 34 is overdue, so it stays in your work.",
    );
    await userEvent.click(snooze);
    await userEvent.click(await screen.findByRole("menuitem", { name: /^Tomorrow/ }));
    const toast = await within(screen.getByRole("region", { name: "Notifications" })).findByRole(
      "dialog",
      {
        name: "Snoozed 2 cases. 1 could not be snoozed: Case 34 is overdue, so it stays in your work.",
      },
    );
    await expect(sent.map((s) => s.action)).toEqual(["snooze", "snooze"]);
    await expect(await screen.findByText("3 selected")).toBeVisible();
    await userEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(sent.map((s) => s.action)).toEqual(["snooze", "snooze", "unsnooze", "unsnooze"]),
    );
    await expect(
      await within(screen.getByRole("region", { name: "Notifications" })).findByRole("dialog", {
        name: "Undone",
      }),
    ).toBeVisible();
  },
};

/** The bar's Snooze offers Pick a date too: a day and a time typed, sent for every row selected. */
export const BulkPickADate: Story = {
  name: "Bulk pick a date",
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    for (const n of [32, 33])
      await userEvent.click(
        canvas.getByRole("checkbox", { name: new RegExp(`^Select Case ${n}`) }),
      );
    await userEvent.click(bar().getByRole("button", { name: /^Snooze/ }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Pick a date" }));
    const picker = within(await screen.findByRole("dialog", { name: "Pick a date" }));
    const day = picker.getByLabelText("Snooze until");
    await waitFor(() => expect(day).toHaveFocus());
    await userEvent.clear(day);
    await userEvent.type(day, "2099-03-04");
    const time = picker.getByLabelText("At");
    await userEvent.clear(time);
    await userEvent.type(time, "15:30");
    await userEvent.click(picker.getByRole("button", { name: "Snooze" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    const until = new Date(2099, 2, 4, 15, 30).toISOString();
    await expect(sent.map((s) => [s.action, s.until])).toEqual([
      ["snooze", until],
      ["snooze", until],
    ]);
    await expect(await screen.findByText("2 selected")).toBeVisible();
  },
};
