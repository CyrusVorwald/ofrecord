import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, within } from "storybook/test";
import { NoCases, NoMatches } from "@/components/empty-states";
import { ApiError } from "@/lib/api";
import { caseQueries, caseRow, GRANT_ID, openRequirement } from "@/testing/stories";
import { CaseList, CaseListError, CaseListSkeleton } from "./case-list";

const budget = openRequirement({
  id: "budget",
  name: "Sentinel budget review",
  due_at: "2026-10-03T09:00:00.000Z",
});
const approval = openRequirement({ id: "approval", name: "Sentinel approval" });
const legal = openRequirement({ id: "legal", name: "Sentinel legal review" });
const review = [{ id: "review", name: "Sentinel review stage" }];
const summary = (open_requirements = [budget], overdue = false) => ({
  active_stages: review,
  open_requirements,
  overdue,
});

const meta = {
  title: "Cases/Case list",
  component: CaseList,
  parameters: { layout: "fullscreen", queries: caseQueries() },
  args: {
    rows: [caseRow(14, { summary: summary() }), caseRow(13, { final_state: "approved" })],
    list: "story",
    pending: false,
    projectSlug: "purchasing",
    group: "none",
    groupTotals: null,
  },
  decorators: [
    (Story) => (
      <main className="flex min-h-svh flex-col">
        <Story />
      </main>
    ),
  ],
} satisfies Meta<typeof CaseList>;
export default meta;
type Story = StoryObj<typeof meta>;

const wide = { viewport: { value: "wide" } };
const phone = { viewport: { value: "phone" } };
const oneRow = (fields: Parameters<typeof caseRow>[1]) => ({ rows: [caseRow(1234, fields)] });
/** The one of an element's copies a screen shows: marks sit beside the title, or on a phone's second line. */
const shown = (elements: HTMLElement[]) => elements.filter((el) => el.checkVisibility());

/**
 * Principle 1 in a row: the stage, every open requirement with whom it waits on in the server's
 * words and its deadline, and how long since the case changed.
 */
export const EveryOpenRequirement: Story = {
  name: "Every open requirement",
  globals: wide,
  args: oneRow({ summary: summary([legal, budget, approval]) }),
  play: async ({ canvas }) => {
    const row = canvas.getByRole("link");
    await expect(row).toHaveAttribute("href", `/projects/purchasing/cases/${caseRow(1234).id}`);
    for (const text of [
      "Case 1234",
      "Sentinel case title 1234",
      "Sentinel review stage",
      "Sentinel legal review",
      "Sentinel budget review",
      "Sentinel approval",
      "sentinel waiting on whoever Sentinel budget review asks",
      "Due 3 Oct",
    ]) {
      await expect(within(row).getByText(text)).toBeVisible();
    }
    await expect(within(row).getByText("Last changed 26 September 2026")).toBeVisible();
    await expect(within(row).queryByText("Sentinel purchase")).toBeNull();
    // Four digits fit the number's column.
    const number = within(row).getByText("Case 1234");
    await expect(number.scrollWidth).toBeLessThanOrEqual(number.clientWidth);
  },
};

/** At 390 px the row is two lines, with no scrolling sideways. */
export const EveryOpenRequirementOnAPhone: Story = {
  name: "Every open requirement, phone",
  globals: phone,
  args: oneRow({ summary: summary([legal, budget, approval]) }),
  play: async ({ canvas }) => {
    for (const name of ["Sentinel legal review", "Sentinel budget review", "Sentinel approval"]) {
      await expect(canvas.getByText(name)).toBeVisible();
    }
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
    await expect(canvas.getByRole("link").getBoundingClientRect().height).toBeLessThanOrEqual(64);
  },
};

/** A requirement the server says waits on the reader marks the row with the one accent. */
export const WaitingOnYou: Story = {
  name: "Waiting on you",
  args: oneRow({
    summary: summary([
      legal,
      { ...approval, waiting_on_you: true, waiting_on: "sentinel waiting on you and Sam Lee" },
    ]),
  }),
  play: async ({ canvas }) => {
    await expect(shown(canvas.getAllByText("Waiting on you"))).toHaveLength(1);
    await expect(canvas.getByText("sentinel waiting on you and Sam Lee")).toBeVisible();
  },
};

/** Comments the reader has not read on a case they follow: one dot, in the row's gutter. */
export const UnreadComments: Story = {
  name: "Unread comments",
  args: oneRow({
    unread_comments: 2,
    summary: summary([{ ...approval, waiting_on_you: true }]),
  }),
  play: async ({ canvas }) => {
    const row = canvas.getByRole("link");
    await expect(row).toHaveAccessibleName(/^Unread comments Case 1234 /);
    await expect(within(row).getAllByRole("img", { name: "Unread comments" })).toHaveLength(1);
  },
};

/** A passed deadline shows the warning mark in place of the date. */
export const Overdue: Story = {
  args: oneRow({
    summary: summary([{ ...budget, due_at: "2026-09-24T09:00:00.000Z", overdue: true }], true),
  }),
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("Overdue")).toHaveLength(1);
    await expect(canvas.queryByText(/^Due/)).toBeNull();
  },
};

/** An ended case is quieter than work in progress: its title muted, its state plain text. */
export const Ended: Story = {
  name: "An ended case",
  args: oneRow({ final_state: "rejected" }),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel case title 1234")).not.toHaveClass("font-medium");
    const [state] = shown(canvas.getAllByText("Rejected"));
    await expect(state?.closest("[data-slot=badge]")).toBeNull();
  },
};

/** A long title gives way to the requirements, which wrap rather than hide. */
export const LongNames: Story = {
  name: "Long title and requirement name",
  globals: wide,
  args: oneRow({
    title:
      "Sentinel replacement laptops, docking stations, and monitors for the design team in the second floor studio",
    summary: summary([
      {
        ...budget,
        name: "Sentinel budget review by the finance office under the delegated authority schedule",
      },
      legal,
      approval,
    ]),
  }),
  play: async ({ canvas }) => {
    const row = canvas.getByRole("link");
    await expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    await expect(canvas.getByText("Sentinel approval")).toBeVisible();
  },
};

/** Rows of several processes name each one's process. */
export const SeveralProcesses: Story = {
  name: "Several processes",
  globals: wide,
  args: {
    rows: [
      caseRow(14, { summary: summary() }),
      caseRow(13, {
        process_id: GRANT_ID,
        process_name: "Sentinel grant",
        summary: summary([approval]),
      }),
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("list", { name: "Cases" }).children).toHaveLength(2);
    await expect(canvas.getByText("Sentinel grant")).toBeVisible();
  },
};

/** Grouped: a heading with the group's name and the server's count, each group a list. */
export const Grouped: Story = {
  args: {
    group: "final_state",
    groupTotals: [
      { key: "active", name: "Sentinel active", total: 41 },
      { key: "approved", name: "Sentinel approved", total: 7 },
    ],
    rows: [caseRow(14), caseRow(12, { final_state: "approved" })],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Sentinel active 41" })).toBeVisible();
    await expect(canvas.getByRole("heading", { name: "Sentinel approved 7" })).toBeVisible();
    await expect(canvas.getByRole("list", { name: "Sentinel active" }).children).toHaveLength(1);
  },
};

export const MoreToShow: Story = {
  name: "More to show",
  args: { more: { hasNextPage: true, isFetchingNextPage: false, fetchNextPage: fn() } },
  play: async ({ canvas, args, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Show more" }));
    await expect(args.more?.fetchNextPage).toHaveBeenCalled();
  },
};

/** Arrow keys and j and k move through the rows, which are one tab stop. */
export const Keyboard: Story = {
  args: { rows: [caseRow(14), caseRow(13), caseRow(12)] },
  play: async ({ canvas, userEvent }) => {
    const rows = canvas.getAllByRole("link");
    await expect(rows.map((row) => row.tabIndex)).toEqual([0, -1, -1]);
    await userEvent.tab();
    await expect(rows[0]).toHaveFocus();
    await userEvent.keyboard("j");
    await expect(rows[1]).toHaveFocus();
    await userEvent.keyboard("{End}");
    await expect(rows[2]).toHaveFocus();
    await userEvent.keyboard("k");
    await expect(rows[1]).toHaveFocus();
  },
};

export const NoCasesYet: StoryObj = {
  name: "No cases yet",
  render: () => (
    <div className="flex p-6">
      <NoCases />
    </div>
  ),
};

/** A built-in View with nothing in it says what is so, with nothing to clear. */
export const EmptyView: StoryObj = {
  name: "An empty view",
  render: () => (
    <div className="flex p-6">
      <NoMatches title="Nothing in Purchasing is waiting on you" />
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button")).toBeNull();
  },
};

const clearSearch = fn();
/** A search that finds nothing offers to clear it. */
export const NoSearchMatches: StoryObj = {
  name: "A search with no matches",
  render: () => (
    <div className="flex p-6">
      <NoMatches
        title="No cases match this search"
        clear={{ label: "Clear search", onClick: clearSearch }}
      />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Clear search" }));
    await expect(clearSearch).toHaveBeenCalled();
  },
};

export const Loading: StoryObj = { render: () => <CaseListSkeleton /> };

/** A list that could not be read says why, with the request's reference. */
export const Failed: StoryObj = {
  render: () => (
    <CaseListError
      error={
        new ApiError(500, {
          error: { code: "internal", message: "Sentinel the list failed.", request_id: "req-9" },
        })
      }
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel the list failed.")).toBeVisible();
    await expect(canvas.getByText("req-9")).toBeVisible();
  },
};
