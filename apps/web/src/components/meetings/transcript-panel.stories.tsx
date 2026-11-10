import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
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
            model: { adapter: "platform", name: "teams", version: "1" },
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

/** One speaker's consecutive lines sit under their name once, as Granola groups them. */
export const Runs: Story = {
  parameters: {
    queries: [
      ...caseQueries(),
      [
        keys.transcript(MEETING_ID),
        page([segment(1), segment(3), segment(5), segment(2), segment(4)]),
      ],
    ],
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Sentinel line 5.")).toBeVisible();
    // Others speak three lines in a row, then Ada two: two names over five lines.
    await expect(canvas.getAllByText("Others")).toHaveLength(1);
    await expect(canvas.getAllByText(people.ada.name)).toHaveLength(1);
  },
};

/**
 * Find in transcript marks every line with the words in place and steps through them, "1 of 2",
 * Enter to the next and Shift with Enter back, the lines around them kept.
 */
export const Find: Story = {
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.transcript(MEETING_ID), page([segment(1), segment(2), segment(4)])],
    ],
  },
  play: async ({ canvas, userEvent }) => {
    const field = await canvas.findByRole("searchbox", { name: "Find in transcript" });
    await userEvent.type(field, "sentinel line");
    await expect(canvas.getByRole("status")).toHaveTextContent("1 of 3");
    await userEvent.keyboard("{Enter}");
    await expect(canvas.getByRole("status")).toHaveTextContent("2 of 3");
    await expect(canvas.getByText("Sentinel line 2.").closest("li")).toHaveAttribute(
      "aria-current",
      "true",
    );
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expect(canvas.getByRole("status")).toHaveTextContent("1 of 3");
    await userEvent.click(canvas.getByRole("button", { name: "Previous match" }));
    await expect(canvas.getByRole("status")).toHaveTextContent("3 of 3");
    await userEvent.clear(field);
    await userEvent.type(field, "line 4");
    await expect(canvas.getByRole("status")).toHaveTextContent("1 of 1");
    // The other lines stay, as a find in place keeps them.
    await expect(canvas.getByText("Sentinel line 2.")).toBeVisible();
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
    const line = canvas.getAllByRole("listitem")[0] as HTMLElement;
    const was = line.getBoundingClientRect();
    const eraser = await canvas.findByRole("button", { name: "Remove these words" });
    await userEvent.click(eraser);
    // Asked in a dialog over the transcript, which moves no line (S9); Cancel has focus.
    const dialog = await screen.findByRole("alertdialog", { name: "Remove these words?" });
    await waitFor(() => expect(within(dialog).getByText(/this cannot be undone/)).toBeVisible());
    await expect(line.getBoundingClientRect()).toEqual(was);
    await expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await expect(
      await within(dialog).findByText(
        "A legal hold covers this transcript, so its words cannot be removed.",
      ),
    ).toBeVisible();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(eraser).toHaveFocus());
  },
};
