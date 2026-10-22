import type { ReturnedItem } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { PROJECT_ID, projectsQuery, wide } from "@/testing/stories";
import { ReturnedGroup, returnedList } from "./returned-group";

const item = (n: number, fields: Partial<ReturnedItem> = {}): ReturnedItem => ({
  case_id: `0190a000-0000-7000-8000-0000000c0${String(n).padStart(3, "0")}`,
  project_id: PROJECT_ID,
  case_number: n,
  case_title: `Sentinel case title ${n}`,
  process_name: "Sentinel purchase request",
  requirement_id: "approval",
  requirement_name: "Approval",
  returned_at: "2026-10-19T09:00:00.000Z",
  waiting: "Waiting for Quote and justification to be resubmitted.",
  waiting_on: "requester",
  due_sentence: "Its deadline is paused until Quote and justification is resubmitted.",
  ...fields,
});

const meta = {
  title: "My work/Returned",
  component: ReturnedGroup,
  parameters: {
    layout: "fullscreen",
    queries: [
      projectsQuery(),
      [
        returnedList.queryKey,
        {
          items: [
            item(60),
            item(61, {
              requirement_name: "Closeout",
              waiting: "Waiting for Final review to be decided again.",
              waiting_on: "others",
              due_sentence: "Its deadline is paused until Final review is decided again.",
            }),
          ],
        },
      ],
    ],
  },
  globals: wide,
  decorators: [
    (Story) => (
      <main className="flex min-h-svh flex-col">
        <Story />
      </main>
    ),
  ],
} satisfies Meta<typeof ReturnedGroup>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * What the reader returned stays in sight (owner decision 2026-10-21): under "Waiting on the
 * requester", a return to a review under "Waiting on others", each saying what it waits for and
 * that its deadline is paused.
 */
export const Returned: Story = {
  play: async ({ canvas }) => {
    const requester = within(canvas.getByRole("list", { name: "Waiting on the requester" }));
    const row = requester.getByRole("link");
    await expect(row).toHaveTextContent("Case 60");
    await expect(row).toHaveTextContent("Waiting for Quote and justification to be resubmitted.");
    await expect(row).toHaveTextContent("Paused");
    await expect(row).toHaveTextContent(
      "Its deadline is paused until Quote and justification is resubmitted.",
    );
    await expect(
      within(canvas.getByRole("list", { name: "Waiting on others" })).getByRole("link"),
    ).toHaveTextContent("Waiting for Final review to be decided again.");
  },
};
