import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, waitFor, within } from "storybook/test";
import { commandResult, json } from "@/testing/fixtures";
import {
  assignmentRow,
  commandApi,
  directoryQuery,
  grants,
  never,
  people,
  posted,
  projectsQuery,
  storyCase,
} from "@/testing/stories";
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
  parameters: { layout: "fullscreen", queries: [projectsQuery(), directoryQuery] },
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

const wide = { viewport: { value: "wide" } };
const phone = { viewport: { value: "phone" } };

/**
 * Each row, under "Waiting on you": the case's number and title, what it asks, its first fact,
 * the deadline's day with the engine's sentence to a screen reader, and how long it has waited.
 */
export const Rows: Story = {
  globals: wide,
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("heading")).toBeNull();
    const region = within(canvas.getByRole("region", { name: "Waiting on you" }));
    const [first, second] = region.getAllByRole("link") as HTMLElement[];
    await expect(first).toHaveAttribute(
      "href",
      `/projects/purchasing/cases/${rows[0]?.case_id}?requirement=approval`,
    );
    for (const text of [
      "Sentinel case title 32",
      "Sentinel decide on approval 32.",
      "32,000.00 USD",
      "3 Oct",
    ]) {
      await expect(within(first as HTMLElement).getByText(text)).toBeVisible();
    }
    await expect(first).toHaveTextContent("Case 32");
    await expect(first).toHaveTextContent("Sentinel amount: 32,000.00 USD");
    await expect(first).toHaveTextContent("Sentinel it is due on 3 October 2026.");
    await expect(first).not.toHaveTextContent("Reason 32");
    await expect(second).toHaveTextContent("Waiting since 20 September 2026");
    await expect(canvas.queryByText("Purchasing")).toBeNull();
  },
};

/** At 1280 px a row is one line, 36 px tall, its columns at one place down the list. */
export const DenseRowWide: Story = {
  name: "Dense row, wide",
  globals: wide,
  play: async ({ canvas }) => {
    const links = canvas.getAllByRole("link");
    for (const link of links) {
      await expect(link.getBoundingClientRect().height).toBeLessThanOrEqual(36);
    }
    const left = (link: HTMLElement, text: RegExp) =>
      within(link).getByText(text).getBoundingClientRect().left;
    const [first, second] = links as [HTMLElement, HTMLElement];
    await expect(left(first, /^Sentinel case title/)).toBe(left(second, /^Sentinel case title/));
    await expect(left(first, /^Sentinel decide/)).toBe(left(second, /^Sentinel decide/));
  },
};

/** At 390 px a row is two lines and 44 px tall at the least. */
export const PhoneRowHeight: Story = {
  name: "Row height, phone",
  globals: phone,
  play: async ({ canvas }) => {
    for (const link of canvas.getAllByRole("link")) {
      await expect(link.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    }
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};

/** A delegator's row the reader may decide for them (2) says whose it is first. */
export const ForADelegator: Story = {
  name: "For a delegator",
  args: { rows: [assignmentRow(36, { on_behalf_of: people.sam.id })] },
  play: async ({ canvas }) => {
    const [row] = canvas.getAllByRole("link") as HTMLElement[];
    await expect(within(row as HTMLElement).getByText("For Sam Lee")).toBeVisible();
  },
};

/**
 * A pool the reader may take offers Take after its row, a tab stop only while its row is the
 * list's, which sends the claim on its press and announces whom the case then waits on.
 */
export const TakeFromPool: Story = {
  name: "Take from a pool",
  args: { rows: [assignmentRow(34), assignmentRow(35, { claimable: true })] },
  beforeEach: commandApi(never, () => json(200, commandResult(storyCase()))),
  play: async ({ canvas, userEvent }) => {
    const [take, ...others] = canvas.getAllByRole("button", { name: "Take" });
    await expect(others).toEqual([]);
    const row = within(canvas.getAllByRole("listitem")[1] as HTMLElement);
    await expect(row.getByRole("button", { name: "Take" })).toBe(take);
    await expect(take).toHaveAttribute("tabindex", "-1");
    await userEvent.click(take as HTMLElement);
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).toMatchObject({ requirement_id: "approval" });
    const headline = storyCase().evaluation.headline as string;
    await waitFor(() => expect(canvas.getByRole("status")).toHaveTextContent(headline));
  },
};

const pools = [assignmentRow(34, { claimable: true }), assignmentRow(35, { claimable: true })];
/** Whether each row's Take is seen, by its opacity once its transition ends. */
const takesSeen = (canvas: {
  getAllByRole: (role: "button", options: { name: string }) => HTMLElement[];
}) =>
  canvas
    .getAllByRole("button", { name: "Take" })
    .map((take) => getComputedStyle(take).opacity === "1");

/**
 * From 768 px, Take is seen only on the row the keys are on, or under the pointer, or holding focus,
 * as Tab to it shows it, over the row's age, which gives way to it; it stays in the page on every
 * row for a screen reader. (The story's pointer is simulated and moves no CSS hover, so the
 * pointer's row is left to the end-to-end tests.)
 */
export const TakeOnlyOnTheActiveRow: Story = {
  name: "Take only on the active row",
  globals: wide,
  args: { rows: pools },
  play: async ({ canvas, userEvent }) => {
    await waitFor(() => expect(takesSeen(canvas)).toEqual([false, false]));
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("jj");
    (document.activeElement as HTMLElement | null)?.blur();
    await waitFor(() => expect(takesSeen(canvas)).toEqual([false, true]));
    const ages = canvas.getAllByText(/^Waiting since/).map((text) => text.parentElement);
    await waitFor(() =>
      expect(ages.map((age) => getComputedStyle(age as HTMLElement).opacity)).toEqual(["1", "0"]),
    );
    canvas.getAllByRole("link")[0]?.focus();
    await userEvent.tab();
    await expect(canvas.getAllByRole("button", { name: "Take" })[0]).toHaveFocus();
    await waitFor(() => expect(takesSeen(canvas)[0]).toBe(true));
  },
};

/**
 * Beside the case, in a list 32 rem wide, Take takes none of a row's width: a pool's title has the
 * width of a title on a row with no Take, and shows in full.
 */
export const TitlesKeepTheirWidth: Story = {
  name: "Titles keep their width",
  globals: wide,
  args: {
    rows: [
      assignmentRow(34, { claimable: true, case_title: "Sentinel toner, team" }),
      assignmentRow(35, { case_title: "Sentinel toner, hall" }),
      assignmentRow(36, { claimable: true, case_title: "Sentinel toner, desk" }),
    ],
  },
  decorators: [
    (Story) => (
      <div className="w-lg">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvas }) => {
    const title = (text: RegExp) => canvas.getByText(text);
    const box = (text: RegExp) => title(text).parentElement?.getBoundingClientRect().width;
    await expect(canvas.getAllByRole("button", { name: "Take" })).toHaveLength(2);
    await expect(box(/team$/)).toBe(box(/hall$/));
    await expect(box(/desk$/)).toBe(box(/hall$/));
    for (const text of [/team$/, /desk$/]) {
      await expect(title(text).scrollWidth).toBeLessThanOrEqual(title(text).clientWidth);
    }
  },
};

/** On a phone, with no pointer or keys to choose a row, every row shows its Take. */
export const TakeOnEveryRowOnAPhone: Story = {
  name: "Take on every row on a phone",
  globals: phone,
  args: { rows: pools },
  play: async ({ canvas }) => {
    await waitFor(() => expect(takesSeen(canvas)).toEqual([true, true]));
  },
};

/** Overdue, Due soon, and Later each lead under a heading when more than one is present. */
export const GroupedByDeadline: Story = {
  name: "Grouped by deadline",
  args: {
    rows: [
      assignmentRow(31, {
        requirement_name: "Sentinel budget review",
        due_at: "2026-09-24T09:00:00.000Z",
        overdue: true,
        due_sentence: "Sentinel it was due 3 days ago.",
      }),
      assignmentRow(34, {
        due_at: "2026-10-03T09:00:00.000Z",
        due_soon: true,
        due_sentence: "Sentinel it is due tomorrow.",
      }),
      ...rows,
    ],
  },
  play: async ({ canvas }) => {
    for (const name of ["Overdue", "Due soon", "Later"]) {
      await expect(canvas.getByRole("heading", { name })).toBeVisible();
    }
    const overdue = within(canvas.getByRole("list", { name: "Overdue" }));
    await expect(overdue.getByText("Overdue")).toBeVisible();
    await expect(overdue.getByRole("link")).toHaveTextContent("Sentinel it was due 3 days ago.");
    await expect(canvas.getByRole("list", { name: "Due soon" }).children).toHaveLength(1);
    await expect(canvas.getByRole("list", { name: "Later" }).children).toHaveLength(2);
  },
};

/** The unread comments on an assigned case mark its row, not a row of their own. */
export const UnreadOnAnAssignment: Story = {
  name: "Unread on an assignment",
  args: {
    rows: [
      assignmentRow(35, { unread_comments: 2 }),
      // A second assignment on the same case leaves the mark to the first.
      assignmentRow(36, {
        case_id: assignmentRow(35).case_id,
        case_number: 35,
        unread_comments: 2,
      }),
    ],
  },
  play: async ({ canvas }) => {
    const [first, second] = canvas.getAllByRole("link") as HTMLElement[];
    await expect(within(first as HTMLElement).getByRole("img", { name: "2 unread" })).toBeVisible();
    await expect(within(second as HTMLElement).queryByRole("img")).toBeNull();
    await expect(canvas.queryByRole("list", { name: "Comments" })).toBeNull();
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
  parameters: { queries: [projectsQuery(grants), directoryQuery] },
  args: { rows: [assignmentRow(41), assignmentRow(42, { project_id: grants.id })] },
  play: async ({ canvas }) => {
    const [, second] = canvas.getAllByRole("link");
    await expect(second).toHaveTextContent("Sentinel grants");
    await expect(second).toHaveAttribute("href", expect.stringContaining("/projects/grants/"));
  },
};

/** At 390 px a long title and a long ask each end in an ellipsis on their own line. */
export const LongAskOnAPhone: Story = {
  name: "Long title and ask, phone",
  globals: phone,
  args: {
    rows: [
      assignmentRow(52, {
        case_title: "Sentinel offsite venue for the planning week in the mountains above the lake",
        ask: "Sentinel add the quote and the justification to Quote and justification.",
        facts: [{ label: "Sentinel amount", text: "30,000.00 USD" }],
      }),
    ],
  },
  play: async ({ canvas }) => {
    const link = canvas.getByRole("link");
    const ask = within(link).getByText(/^Sentinel add the quote/);
    await expect(ask).toBeVisible();
    await expect(ask.scrollWidth).toBeGreaterThan(ask.clientWidth);
    // Two lines: the title's, then the number's and the ask's.
    await expect(link.getBoundingClientRect().height).toBeLessThanOrEqual(64);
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
