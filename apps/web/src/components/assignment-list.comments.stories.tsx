import type { UnreadCaseRow } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, within } from "storybook/test";
import {
  assignmentRow,
  caseQueries,
  grants,
  PROJECT_ID,
  people,
  projectsQuery,
} from "@/testing/stories";
import { AssignmentList } from "./assignment-list";

/** A followed case with comments the reader has not read, as `list-unread-cases` lists it. */
const unreadRow = (n: number, fields: Partial<UnreadCaseRow> = {}): UnreadCaseRow => ({
  case_id: `0190a000-0000-7000-8000-0000000c0${String(n).padStart(3, "0")}`,
  project_id: PROJECT_ID,
  number: n,
  title: `Sentinel case title ${n}`,
  process_name: "Sentinel purchase",
  unread: 2,
  last_comment_at: "2026-09-26T15:00:00.000Z",
  last_author_actor_id: people.rowan.id,
  ...fields,
});
const rows = [
  unreadRow(21, { unread: 3 }),
  unreadRow(22, { unread: 1, last_author_actor_id: people.sam.id }),
];

const meta = {
  title: "My work/Comments",
  component: AssignmentList,
  parameters: { layout: "fullscreen", queries: [...caseQueries(), projectsQuery()] },
  args: { rows: [], comments: { rows, total: rows.length } },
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
 * After the assignments, its own heading with how many cases, then each case in the assignments'
 * columns: the unread mark and count, its number and title, who wrote the last comment, and how long
 * ago; a row opens its History. The keys move through both groups as one list.
 */
export const WithAssignments: Story = {
  name: "With assignments",
  args: { rows: [assignmentRow(32)] },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("heading", { name: "Comments 2" })).toBeVisible();
    const list = within(canvas.getByRole("list", { name: "Comments" }));
    const [first] = list.getAllByRole("link");
    await expect(first).toHaveAttribute(
      "href",
      `/projects/purchasing/cases/${rows[0]?.case_id}?tab=history`,
    );
    for (const text of ["Sentinel case title 21", "last by Rowan Reviewer"]) {
      await expect(within(first as HTMLElement).getByText(text)).toBeVisible();
    }
    await expect(first).toHaveTextContent("Case 21");
    await expect(within(first as HTMLElement).getByRole("img", { name: "3 unread" })).toBeVisible();
    await expect(
      within(first as HTMLElement).getByText("on 26 September 2026"),
    ).toBeInTheDocument();
    await expect(list.getByText("last by Sam Lee")).toBeVisible();
    await expect(canvas.queryByText("Purchasing")).toBeNull();
    const [assignment] = canvas.getAllByRole("link");
    await userEvent.tab();
    await expect(assignment).toHaveFocus();
    await expect(first).toHaveAttribute("tabindex", "-1");
    await userEvent.keyboard("{ArrowDown}");
    await expect(first).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    await expect(assignment).toHaveFocus();
  },
};

/**
 * A case with an assignment and unread comments shows once, on its assignment, as the server's
 * Comments leave it out (`unassigned`).
 */
export const OnceWhenAssigned: Story = {
  name: "Once when assigned",
  args: {
    rows: [assignmentRow(22, { unread_comments: 1 })],
    comments: { rows: [unreadRow(21, { unread: 3 })], total: 1 },
  },
  play: async ({ canvas }) => {
    const matching = canvas
      .getAllByRole("link")
      .filter((link) => link.textContent?.includes("Case 22"));
    await expect(matching).toHaveLength(1);
    await expect(
      within(matching[0] as HTMLElement).getByRole("img", { name: "1 unread" }),
    ).toBeVisible();
  },
};

/** Nothing waits on the reader: their comments alone. */
export const CommentsOnly: Story = {
  name: "Comments only",
  parameters: { queries: [...caseQueries(), projectsQuery(grants)] },
  args: { comments: { rows: [unreadRow(23, { project_id: grants.id })], total: 1 } },
  play: async ({ canvas }) => {
    const row = canvas.getByRole("link");
    await expect(row).toHaveTextContent("Sentinel grants");
    await expect(row).toHaveAttribute("href", expect.stringContaining("/projects/grants/"));
  },
};

/** More than a page: the total counts them all, and Show more reads the next. */
export const Many: Story = {
  name: "Many, with Show more",
  args: {
    comments: {
      rows: Array.from({ length: 25 }, (_, i) => unreadRow(30 + i)),
      total: 31,
      more: { hasNextPage: true, isFetchingNextPage: false, fetchNextPage: fn() },
    },
  },
  play: async ({ args, canvas, userEvent }) => {
    await expect(canvas.getByRole("heading", { name: "Comments 31" })).toBeVisible();
    await expect(canvas.getAllByRole("link")).toHaveLength(25);
    await userEvent.click(canvas.getByRole("button", { name: "Show more" }));
    await expect(args.comments?.more?.fetchNextPage).toHaveBeenCalled();
  },
};

/** At 390 px a long title gives way and the line under it wraps. */
export const OnAPhone: Story = {
  name: "Phone",
  globals: { viewport: { value: "phone" } },
  args: {
    comments: {
      rows: [
        unreadRow(24, { title: "Sentinel offsite venue for the planning week in the mountains" }),
      ],
      total: 1,
    },
  },
  play: async () => {
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};
