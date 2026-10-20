import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { keys } from "@/lib/keys";
import { MEETING_ID, segment } from "@/testing/meetings";
import { caseQueries, mockApi, PROJECT_ID, page, people } from "@/testing/stories";
import { TranscriptPanel } from "./transcript-panel";

const at = { project_id: PROJECT_ID, meeting_id: MEETING_ID };
const meta = {
  title: "Meetings/Transcript",
  component: TranscriptPanel,
  args: { at, me: people.ada.id, live: [], interim: {}, empty: "No transcript yet." },
  parameters: { queries: [...caseQueries(), [keys.transcript(MEETING_ID), page([])]] },
} satisfies Meta<typeof TranscriptPanel>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing heard yet: what the drawer says. */
export const Empty: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("No transcript yet.")).toBeVisible();
  },
};

/** The reader's own lines on the right, others on the left, a gap where someone was left out. */
export const Captured: Story = {
  args: { interim: { 1: "and the second quo" } },
  parameters: {
    queries: [
      ...caseQueries(),
      [
        keys.transcript(MEETING_ID),
        page([segment(1), segment(2), segment(3, { excluded: true, text: "" }), segment(4)]),
      ],
    ],
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Sentinel line 2.")).toBeVisible();
    await expect(canvas.getByText("Left out of the transcript")).toBeVisible();
    await expect(canvas.getByText("and the second quo")).toBeVisible();
    await expect(canvas.getByRole("searchbox", { name: "Find in transcript" })).toBeVisible();
  },
};

/** A Teams transcript: each speaker by their Teams name, said to come from Microsoft Teams. */
export const FromTeams: Story = {
  parameters: {
    queries: [
      ...caseQueries(),
      [
        keys.transcript(MEETING_ID),
        page([
          segment(1, {
            channel: null,
            speaker_label: "Rowan Reviewer",
            speaker_source: "platform",
            speaker_actor_id: people.rowan.id,
            adapter: "platform",
            model_name: "teams",
          }),
        ]),
      ],
    ],
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("from Microsoft Teams")).toBeVisible();
    await expect(canvas.getByText("Rowan Reviewer")).toBeVisible();
  },
};

/** Find in transcript keeps the lines that hold the words. */
export const Find: Story = {
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.transcript(MEETING_ID), page([segment(1), segment(2), segment(4)])],
    ],
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(
      await canvas.findByRole("searchbox", { name: "Find in transcript" }),
      "line 4",
    );
    await expect(canvas.getByText("Sentinel line 4.")).toBeVisible();
    await expect(canvas.queryByText("Sentinel line 2.")).toBeNull();
  },
};

/** A line whose words someone removed reads so, with its time and speaker kept. */
export const Removed: Story = {
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.transcript(MEETING_ID), page([segment(1), segment(2, { redacted: true, text: "" })])],
    ],
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Words removed")).toBeVisible();
  },
};

/**
 * An attendee removes a line's words: one quiet control on the line, asked once in place, since it
 * cannot be undone; a legal hold's refusal is said there.
 */
export const RemoveUnderHold: Story = {
  args: { mayRemove: true },
  parameters: {
    queries: [...caseQueries(), [keys.transcript(MEETING_ID), page([segment(1)])]],
  },
  beforeEach: () =>
    mockApi([
      [
        /POST \/api\/v1\/projects\/.*\/meetings\/.*\/segments\/.*\/redact/,
        () =>
          Response.json(
            {
              error: {
                code: "refused",
                message: "A legal hold covers this transcript, so its words cannot be removed.",
                request_id: null,
                details: {
                  refusal: {
                    code: "transcript-held",
                    message: "A legal hold covers this transcript, so its words cannot be removed.",
                  },
                },
              },
            },
            { status: 422 },
          ),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Remove these words" }));
    await expect(canvas.getByText(/This cannot be undone/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Remove" }));
    await expect(
      await canvas.findByText(
        "A legal hold covers this transcript, so its words cannot be removed.",
      ),
    ).toBeVisible();
  },
};
