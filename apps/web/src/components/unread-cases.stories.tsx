import type { UnreadCaseRow } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, within } from "storybook/test";
import type { Project } from "@/lib/tables";
import {
  assignmentRow,
  caseQueries,
  PROJECT_ID,
  people,
  purchasing as purchasingProject,
} from "@/testing/stories";
import { AssignmentList } from "./assignment-list";
import { NothingWaiting } from "./empty-states";
import { UnreadCases } from "./unread-cases";

const purchasing: Project = purchasingProject();
const grants: Project = {
  ...purchasing,
  id: "0190a000-0000-7000-8000-0000000000a2",
  name: "Sentinel grants",
  slug: "grants",
};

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
  component: UnreadCases,
  parameters: { layout: "fullscreen", queries: caseQueries() },
  args: { rows, total: rows.length, projects: [purchasing] },
  decorators: [
    (Story) => (
      <main className="flex min-h-svh flex-col">
        <Story />
      </main>
    ),
  ],
} satisfies Meta<typeof UnreadCases>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * After the assignments, its own heading with how many cases, then each case in the assignments'
 * row: its title, then its number, how many comments are unread, and who wrote the last and how
 * long ago; a row opens its History.
 */
export const WithAssignments: Story = {
  name: "With assignments",
  render: (args) => (
    <>
      <AssignmentList rows={[assignmentRow(32)]} total={1} projects={[purchasing]} />
      <UnreadCases {...args} />
    </>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Comments 2" })).toBeVisible();
    const list = within(canvas.getByRole("list", { name: "Comments" }));
    const [first] = list.getAllByRole("link");
    await expect(first).toHaveAttribute(
      "href",
      `/projects/purchasing/cases/${rows[0]?.case_id}?tab=history`,
    );
    for (const text of [
      "Case 21",
      "Sentinel case title 21",
      "3 unread",
      "last by Rowan Reviewer",
    ]) {
      await expect(within(first as HTMLElement).getByText(text)).toBeVisible();
    }
    await expect(
      within(first as HTMLElement).getByText("on 26 September 2026"),
    ).toBeInTheDocument();
    await expect(list.getByText("last by Sam Lee")).toBeVisible();
    await expect(canvas.queryByText("Purchasing")).toBeNull();
  },
};

/** Nothing waits on the reader, and their comments follow the empty state. */
export const CommentsOnly: Story = {
  name: "Comments only",
  args: {
    projects: [purchasing, grants],
    rows: [unreadRow(23, { project_id: grants.id })],
    total: 1,
  },
  render: (args) => (
    <>
      <div className="flex p-6">
        <NothingWaiting />
      </div>
      <UnreadCases {...args} />
    </>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Nothing is waiting on you")).toBeVisible();
    const row = canvas.getByRole("link");
    await expect(row).toHaveTextContent("Sentinel grants");
    await expect(row).toHaveAttribute("href", expect.stringContaining("/projects/grants/"));
  },
};

/** More than a page: the total counts them all, and Show more reads the next. */
export const Many: Story = {
  name: "Many, with Show more",
  args: {
    rows: Array.from({ length: 25 }, (_, i) => unreadRow(30 + i)),
    total: 31,
    more: { hasNextPage: true, isFetchingNextPage: false, fetchNextPage: fn() },
  },
  play: async ({ args, canvas, userEvent }) => {
    await expect(canvas.getByRole("heading", { name: "Comments 31" })).toBeVisible();
    await expect(canvas.getAllByRole("link")).toHaveLength(25);
    await userEvent.click(canvas.getByRole("button", { name: "Show more" }));
    await expect(args.more?.fetchNextPage).toHaveBeenCalled();
  },
};

/** At 390 px a long title gives way and the line under it wraps. */
export const OnAPhone: Story = {
  name: "Phone",
  globals: { viewport: { value: "phone" } },
  args: {
    rows: [
      unreadRow(24, { title: "Sentinel offsite venue for the planning week in the mountains" }),
    ],
    total: 1,
  },
  play: async () => {
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};
