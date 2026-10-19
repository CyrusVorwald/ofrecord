import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { meetingRow } from "@/testing/meetings";
import { CASE_ID, caseQueries, PROJECT_ID, page, people, session } from "@/testing/stories";
import { MeetingsList } from "./meetings-list";

const writer = session(people.ada, {
  organization: [],
  projects: { [PROJECT_ID]: ["project.read", "project.write"] },
});
const listKey = keys.meetingList(CASE_ID);

const meta = {
  title: "Meetings/List",
  component: MeetingsList,
  args: { at: { project_id: PROJECT_ID, case_id: CASE_ID }, caseNumber: 35 },
  parameters: { queries: [...caseQueries(), [keys.session(), writer], [listKey, page([])]] },
} satisfies Meta<typeof MeetingsList>;
export default meta;
type Story = StoryObj<typeof meta>;

/** No meetings yet: what a meeting does here, Schedule meeting, and Link meeting. */
export const Empty: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/No meetings yet/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Schedule meeting" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Link meeting" })).toBeVisible();
  },
};

/** Meetings at the case's density, each with where its transcript comes from in words. */
export const Listed: Story = {
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.session(), writer],
      [
        listKey,
        page([
          meetingRow(1, { starts_at: "2099-10-20T14:00:00.000Z" }),
          meetingRow(2, { source: "teams", platform_state: "fetched", has_transcript: true }),
          meetingRow(3, { source: "teams", platform_state: "blocked_by_policy" }),
          meetingRow(4, { capture_state: "capturing" }),
          meetingRow(5, { source: "upload", capture_state: "ended", has_transcript: true }),
        ]),
      ],
    ],
  },
  play: async ({ canvas }) => {
    const list = within(await canvas.findByRole("list"));
    await expect(list.getByText("Upcoming")).toBeVisible();
    await expect(list.getByText("Transcript from Microsoft Teams")).toBeVisible();
    await expect(
      list.getByText("Your organization's Teams policy blocks transcripts"),
    ).toBeVisible();
    await expect(list.getByText("Transcribing")).toBeVisible();
    await expect(list.getByText("Uploaded transcript")).toBeVisible();
  },
};

/** A reader who may not write sees the meetings and neither button. */
export const ReadOnly: Story = {
  parameters: {
    queries: [...caseQueries(), [keys.session(), session()], [listKey, page([meetingRow(1)])]],
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Sentinel meeting 1")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Schedule meeting" })).toBeNull();
  },
};
