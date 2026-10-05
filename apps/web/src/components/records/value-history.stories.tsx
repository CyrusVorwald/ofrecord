import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { projectList, recordHistory } from "@/lib/tables";
import { caseQueries, recordId, valueRow } from "@/testing/stories";
import { ValueHistory } from "./value-history";

const id = recordId(1);

const meta = {
  title: "Records/Value history",
  component: ValueHistory,
  args: { recordId: id, asOf: undefined },
  parameters: {
    queries: [
      ...caseQueries(),
      [projectList.queryKey, { items: [], next_cursor: null }],
      [
        recordHistory.infiniteListOptions({ record_id: id, limit: 50 }).queryKey,
        {
          pages: [
            {
              items: [valueRow(1, { active_until: "2026-09-02T09:00:07.000Z", channel: "api" })],
              next_cursor: "next",
            },
          ],
          pageParams: [undefined],
        },
      ],
    ],
  },
  decorators: [
    (Story) => (
      <div className="max-w-3xl p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ValueHistory>;
export default meta;
type Story = StoryObj<typeof meta>;

/** What the record page's stories leave: the as-of link, to the second, until when, who, and how. */
export const Values: Story = {
  play: async ({ canvas }) => {
    const row = within(canvas.getByRole("listitem"));
    await expect(
      row.getByRole("link", { name: "the record as of 1 September 2026, 09:00:00 UTC" }),
    ).toHaveAttribute("href", "/?as_of=2026-09-01T09%3A00%3A00.000Z");
    await expect(row.getByText("2 September 2026, 09:00:07 UTC")).toBeVisible();
    await expect(row.getByText("Set by Rowan Reviewer")).toBeVisible();
    await expect(row.getByText("Through the API")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Show more" })).toBeVisible();
  },
};
