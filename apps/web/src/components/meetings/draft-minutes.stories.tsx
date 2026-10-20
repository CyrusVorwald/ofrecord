import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { keys } from "@/lib/keys";
import { MEETING_ID } from "@/testing/meetings";
import { CASE_ID, caseQueries, mockApi, PROJECT_ID, storyCase } from "@/testing/stories";
import { DraftMinutes } from "./draft-minutes";

const VERSION = "0190a000-0000-7000-8000-0000000000cc";
const outline = {
  id: "review-minutes",
  kind: "minutes",
  name: "Review meeting minutes",
  sections: [{ heading: "Decided" }],
};
const queries = [
  ...caseQueries(),
  [
    keys.meta(),
    {
      features: { assistant: true },
      api_versions: {},
      operations: [],
      toolsets: [],
      release: "dev",
    },
  ],
  [keys.caseDetail(CASE_ID), storyCase()],
  [keys.outlines(VERSION), [outline]],
  [keys.brief(CASE_ID, outline.id, MEETING_ID), { brief: null }],
];

const meta = {
  title: "Meetings/Draft minutes",
  component: DraftMinutes,
  args: { projectId: PROJECT_ID, caseId: CASE_ID, meetingId: MEETING_ID },
  parameters: { queries },
  // A turn an earlier story left followed would be come back to; each story starts with none.
  beforeEach: () => {
    for (const key of Object.keys(window.localStorage))
      if (key.startsWith("ofrecord.brief.turn:")) window.localStorage.removeItem(key);
  },
} satisfies Meta<typeof DraftMinutes>;
export default meta;
type Story = StoryObj<typeof meta>;

/** None yet: what it drafts from, and Draft minutes. */
export const Empty: Story = {
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText("Draft the review meeting minutes from the transcript and the case."),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Draft minutes" })).toBeEnabled();
  },
};

/** Minutes written as the brief is: the text as it comes, with Stop, nothing kept until done. */
export const Writing: Story = {
  beforeEach: () =>
    mockApi([
      [
        /POST \/api\/v1\/projects\/.*\/cases\/.*\/briefs\/stream/,
        () =>
          new Response(
            new ReadableStream({
              start(controller) {
                for (const [i, [name, data]] of [
                  ["turn", { turn_id: "0190a000-0000-7000-8000-00000000f0aa" }],
                  ["round", { type: "round" }],
                  [
                    "text",
                    { type: "text", delta: "## Decided\n- The second quote is due Friday." },
                  ],
                ].entries())
                  controller.enqueue(
                    new TextEncoder().encode(
                      `event: ${name}\nid: ${i}\ndata: ${JSON.stringify(data)}\n\n`,
                    ),
                  );
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          ),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Draft minutes" }));
    await expect(await canvas.findByText(/The second quote is due Friday/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Stop" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Drafting" })).toBeDisabled();
  },
};
