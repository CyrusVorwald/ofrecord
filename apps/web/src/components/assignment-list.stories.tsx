import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import type { Project } from "@/lib/tables";
import { assignmentRow, PROJECT_ID } from "@/testing/stories";
import { AssignmentList, AssignmentListSkeleton } from "./assignment-list";
import { NothingWaiting } from "./empty-states";

const project = (id: string, name: string, slug: string): Project => ({
  id,
  name,
  slug,
  archived_at: null,
  created_at: "2026-09-01T09:00:00.000Z",
  updated_at: "2026-09-01T09:00:00.000Z",
});
const purchasing = project(PROJECT_ID, "Purchasing", "purchasing");
const grants = project("0190a000-0000-7000-8000-0000000000a2", "Sentinel grants", "grants");

/** As the server orders them: by deadline, then the oldest. */
const rows = [
  assignmentRow(32, {
    due_at: "2026-10-03T09:00:00.000Z",
    due_sentence: "Sentinel it is due on 3 October 2026.",
  }),
  assignmentRow(33),
];

const meta = {
  title: "My work",
  component: AssignmentList,
  parameters: { layout: "fullscreen" },
  args: { rows, total: rows.length, projects: [purchasing] },
  decorators: [
    (Story) => (
      <main className="flex min-h-svh flex-col">
        <Story />
      </main>
    ),
  ],
} satisfies Meta<typeof AssignmentList>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Each row: the case's title and the requirement, then what it asks, the case's lead facts, its
 * number, and its deadline or how long it has waited, all as the server wrote them.
 */
export const Rows: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("heading")).toBeNull();
    const [first, second] = canvas.getAllByRole("link") as HTMLElement[];
    await expect(first).toHaveAttribute(
      "href",
      `/projects/purchasing/cases/${rows[0]?.case_id}?requirement=approval`,
    );
    for (const text of [
      "Sentinel case title 32",
      "Sentinel approval 32",
      "Sentinel decide on approval 32.",
      "Sentinel amount: 32,000.00 USD",
      "Sentinel reason: Reason 32",
      "Case 32",
      "Sentinel it is due on 3 October 2026.",
    ]) {
      await expect(within(first as HTMLElement).getByText(text)).toBeVisible();
    }
    await expect(
      within(second as HTMLElement).getByText("Waiting since 20 September 2026"),
    ).toBeVisible();
    await expect(canvas.queryByText("Purchasing")).toBeNull();
  },
};

/** Anything overdue leads under its own heading, the rest after, each with its count. */
export const OverdueFirst: Story = {
  name: "Overdue first",
  args: {
    total: 3,
    rows: [
      assignmentRow(31, {
        requirement_name: "Sentinel budget review",
        due_at: "2026-09-24T09:00:00.000Z",
        overdue: true,
        due_sentence: "Sentinel it was due 3 days ago.",
      }),
      ...rows,
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Overdue 1" })).toBeVisible();
    await expect(canvas.getByRole("heading", { name: "Waiting on you 2" })).toBeVisible();
    const overdue = within(canvas.getByRole("list", { name: "Overdue" }));
    await expect(overdue.getByText("Sentinel it was due 3 days ago.")).toBeVisible();
    await expect(canvas.getByRole("list", { name: "Waiting on you" }).children).toHaveLength(2);
  },
};

/** Someone in several Projects sees which each case is in. */
export const SeveralProjects: Story = {
  name: "Several projects",
  args: {
    projects: [purchasing, grants],
    rows: [assignmentRow(41), assignmentRow(42, { project_id: grants.id })],
  },
  play: async ({ canvas }) => {
    const [, second] = canvas.getAllByRole("link");
    await expect(second).toHaveTextContent("Sentinel grants");
    await expect(second).toHaveAttribute("href", expect.stringContaining("/projects/grants/"));
  },
};

/** At 390 px a row's second line wraps, however long its facts. */
export const LongFactsOnAPhone: Story = {
  name: "Long facts, phone",
  globals: { viewport: { value: "phone" } },
  args: {
    rows: [
      assignmentRow(51, {
        facts: [
          { label: "Sentinel amount", text: "38,000.00 USD" },
          {
            label: "Sentinel reason",
            text: "Offsite venue for the planning week in the mountains",
          },
        ],
      }),
    ],
  },
  play: async () => {
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};

/** The rows are one tab stop, moved through with the arrow keys. */
export const Keyboard: Story = {
  play: async ({ canvas, userEvent }) => {
    const links = canvas.getAllByRole("link");
    await userEvent.tab();
    await expect(links[0]).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(links[1]).toHaveFocus();
  },
};

export const NothingWaitingOnYou: StoryObj = {
  name: "Nothing waiting",
  render: () => (
    <div className="flex p-6">
      <NothingWaiting />
    </div>
  ),
};

export const Loading: StoryObj = { render: () => <AssignmentListSkeleton /> };
