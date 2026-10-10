import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, waitFor, within } from "storybook/test";
import { assignmentRow, grants, projectsQuery } from "@/testing/stories";
import { AssignmentList, AssignmentListSkeleton } from "./assignment-list";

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
  parameters: { layout: "fullscreen", queries: [projectsQuery()] },
  args: { rows },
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

/** Anything overdue leads under its own heading, the rest after. */
export const OverdueFirst: Story = {
  name: "Overdue first",
  args: {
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
    await expect(canvas.getByRole("heading", { name: "Overdue" })).toBeVisible();
    await expect(canvas.getByRole("heading", { name: "Waiting on you" })).toBeVisible();
    const overdue = within(canvas.getByRole("list", { name: "Overdue" }));
    await expect(overdue.getByText("Sentinel it was due 3 days ago.")).toBeVisible();
    await expect(canvas.getByRole("list", { name: "Waiting on you" }).children).toHaveLength(2);
  },
};

/** Show more reads the next rows and moves focus to the first of them. */
export const MoreToShow: Story = {
  name: "More to show",
  render: function Render(args) {
    const [shown, setShown] = useState([assignmentRow(32)]);
    return (
      <AssignmentList
        {...args}
        rows={shown}
        more={{
          hasNextPage: shown.length < 2,
          isFetchingNextPage: false,
          fetchNextPage: () => setShown((r) => [...r, assignmentRow(33)]),
        }}
      />
    );
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(canvas.getAllByRole("link")[1]).toHaveFocus());
  },
};

/** Someone in several Projects sees which each case is in. */
export const SeveralProjects: Story = {
  name: "Several projects",
  parameters: { queries: [projectsQuery(grants)] },
  args: { rows: [assignmentRow(41), assignmentRow(42, { project_id: grants.id })] },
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

/** At 390 px a part too long for its line wraps with its dot after its last word, never starting a line. */
export const LongAskOnAPhone: Story = {
  name: "Long ask, phone",
  globals: { viewport: { value: "phone" } },
  args: {
    rows: [
      assignmentRow(52, {
        ask: "Sentinel add the quote and the justification to Quote and justification.",
        facts: [{ label: "Sentinel amount", text: "30,000.00 USD" }],
      }),
    ],
  },
  play: async ({ canvasElement }) => {
    const dots = [...canvasElement.querySelectorAll<HTMLElement>("[aria-hidden]")].filter(
      (dot) => dot.textContent === "·",
    );
    await expect(dots.length).toBeGreaterThan(0);
    for (const dot of dots) {
      const line = dot.closest(".flex-wrap")?.getBoundingClientRect().left ?? 0;
      await expect(dot.getBoundingClientRect().left).toBeGreaterThan(line + 1);
    }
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

/** From the page, before any row has focus, j and k move through the rows; / is left to the page. */
export const KeyboardFromThePage: Story = {
  play: async ({ canvas, userEvent }) => {
    const rows = canvas.getAllByRole("link");
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("j");
    await expect(rows[0]).toHaveFocus();
    await expect(rows[0]).toHaveAttribute("data-active");
    await userEvent.keyboard("j");
    await expect(rows[1]).toHaveFocus();
    await expect(rows[0]).not.toHaveAttribute("data-active");
    await expect(rows[1]).toHaveAttribute("data-active");
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("/");
    await expect(document.body).toHaveFocus();
    await userEvent.keyboard("k");
    await expect(rows[0]).toHaveFocus();
  },
};

export const Loading: StoryObj = { render: () => <AssignmentListSkeleton /> };
