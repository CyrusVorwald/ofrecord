import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { MEETING_ID, meeting, nativeMeta, segment } from "@/testing/meetings";
import { caseQueries, PROJECT_ID, page, people, session, wide } from "@/testing/stories";
import { MeetingView } from "./meeting-view";

const at = { project_id: PROJECT_ID, meeting_id: MEETING_ID };
const writer = session(people.ada, {
  organization: [],
  projects: { [PROJECT_ID]: ["project.read", "project.write"] },
});
const notes = { content: null, client_at: null, updated_at: null };
const queries = (m = meeting(), extra: unknown[][] = []) => [
  ...caseQueries(),
  [keys.session(), writer],
  [keys.meeting(MEETING_ID), m],
  [keys.transcript(MEETING_ID), page([])],
  [keys.personalNotes(MEETING_ID), notes],
  [keys.platformSummaries(MEETING_ID), page([])],
  ...extra,
];

const meta = {
  title: "Meetings/Meeting",
  component: MeetingView,
  args: { at },
  globals: wide,
  parameters: { layout: "fullscreen", queries: queries() },
} satisfies Meta<typeof MeetingView>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Before a transcript: Your notes, private; Upload transcript; no capture, which is paused. */
export const Scheduled: Story = {
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole("heading", { name: "Sentinel risk review" }),
    ).toBeVisible();
    await expect(canvas.getByText("Only you can see your notes.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Upload transcript" })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Capture" })).toBeNull();
  },
};

/** Where a deployment turns OfRecord's own capture on (paused by default): Capture. */
export const CaptureOn: Story = {
  parameters: { queries: queries(meeting(), [nativeMeta]) },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("button", { name: "Capture" })).toBeVisible();
  },
};

/** Capture on, but off for this process: the bar says so, and upload still works. */
export const Unavailable: Story = {
  parameters: {
    queries: queries(meeting({ capture_unavailable: "Capture is off for this process." }), [
      nativeMeta,
    ]),
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Capture is off for this process.")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Capture" })).toBeNull();
  },
};

/** Someone else captures: the indicator by their name, Pause and Stop, and Acknowledge. */
export const CapturedByAnother: Story = {
  parameters: {
    queries: queries(meeting({ capture_state: "capturing", capture_actor_id: people.rowan.id }), [
      [keys.transcript(MEETING_ID), page([segment(1), segment(2)])],
      nativeMeta,
    ]),
  },
  play: async ({ canvas }) => {
    const bar = within(await canvas.findByRole("status"));
    await expect(bar.getByText("Capturing")).toBeVisible();
    await expect(bar.getByRole("button", { name: "Pause" })).toBeVisible();
    await expect(bar.getByRole("button", { name: "Stop" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Acknowledge" })).toBeVisible();
  },
};

/** The reader's capture in another tab: Reconnect, and nothing streams from here. */
export const MineElsewhere: Story = {
  parameters: {
    queries: queries(meeting({ capture_state: "paused", capture_actor_id: people.ada.id }), [
      nativeMeta,
    ]),
  },
  play: async ({ canvas }) => {
    const bar = within(await canvas.findByRole("status"));
    await expect(bar.getByText("Paused")).toBeVisible();
    await expect(bar.getByRole("button", { name: "Reconnect" })).toBeVisible();
    await expect(bar.getByRole("button", { name: "Resume" })).toBeVisible();
  },
};

/** A Teams meeting: where its transcript stands, and Copilot's summary apart, labelled. */
export const FromTeams: Story = {
  parameters: {
    queries: queries(meeting({ source: "teams", platform_state: "fetched" }), [
      [
        keys.platformSummaries(MEETING_ID),
        page([
          {
            id: "s1",
            platform: "teams",
            product: "Microsoft 365 Copilot",
            label: "Written by Microsoft 365 Copilot. Not reviewed in OfRecord.",
            notes: [{ title: "Sentinel budget", text: "One quote so far.", points: [] }],
            action_items: [{ title: "Quote", text: "Send the second quote.", owner: "Ana Ruiz" }],
            fetched_at: "2026-10-16T15:00:00.000Z",
          },
        ]),
      ],
    ]),
  },
  play: async ({ canvas, userEvent }) => {
    await expect((await canvas.findAllByText(/Transcript from Microsoft Teams/))[0]).toBeVisible();
    await userEvent.click(canvas.getByRole("tab", { name: "Microsoft 365 Copilot" }));
    await expect(
      canvas.getByText("Written by Microsoft 365 Copilot. Not reviewed in OfRecord."),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Capture" })).toBeNull();
  },
};

/** Teams blocked by the tenant's policy: said plainly in the transcript's place. */
export const BlockedByPolicy: Story = {
  parameters: {
    queries: queries(meeting({ source: "teams", platform_state: "blocked_by_policy" })),
  },
  play: async ({ canvas }) => {
    const said = await canvas.findAllByText("Your organization's Teams policy blocks transcripts");
    await expect(said.length).toBeGreaterThan(0);
  },
};

/**
 * The person who uploaded the transcript leaves an attendee out: the attendee's menu offers it,
 * and one already left out reads so, with no menu.
 */
export const LeaveOut: Story = {
  parameters: {
    queries: queries(
      meeting({
        capture_state: "ended",
        capture_actor_id: people.ada.id,
        consent_events: [
          {
            id: "e1",
            kind: "speaker_excluded",
            attendee_id: "a2",
            actor_id: people.ada.id,
            rule_ids: [],
            segment_id: null,
            detail: {},
            occurred_at: "2026-10-16T14:05:00.000Z",
          },
        ],
        attendees: [
          ...meeting().attendees,
          {
            id: "a3",
            actor_id: null,
            name: "Dana Pike",
            email: "dana@cedarpike.example",
            kind: "outside",
            attended: true,
          },
        ],
      }),
    ),
  },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText(/left out/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: /Dana Pike/ }));
    const item = await screen.findByRole("menuitem", { name: "Leave out of the transcript" });
    // The menu opens with a short animation.
    await waitFor(() => expect(item).toBeVisible());
  },
};

/** A meeting Ada Approver, the reader, did not attend. */
const notAttended = (fields: Parameters<typeof meeting>[0]) =>
  queries(
    meeting({
      ...fields,
      attendees: meeting().attendees.filter((a) => a.actor_id !== people.ada.id),
    }),
  );

/**
 * Someone who did not attend an uploaded, ended meeting: the transcript says it is the attendees'
 * to read, never "Listening…", and there are no notes to write and no minutes to draft.
 */
export const NotAttended: Story = {
  parameters: {
    queries: notAttended({
      source: "upload",
      capture_state: "ended",
      case_ids: ["0190a000-0000-7000-8000-00000000c001"],
    }),
  },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText("The transcript is for the people who attended."),
    ).toBeVisible();
    await expect(canvas.queryByText("Listening…")).toBeNull();
    await expect(canvas.queryByRole("textbox", { name: "Your notes" })).toBeNull();
    await expect(canvas.queryByText("Only you can see your notes.")).toBeNull();
    await expect(canvas.queryByRole("region", { name: "Minutes" })).toBeNull();
  },
};

/** Someone who did not attend a meeting with no transcript yet: it says only that there is none. */
export const NotAttendedNoTranscript: Story = {
  name: "Not attended, no transcript",
  parameters: {
    queries: notAttended({ source: "ofrecord", capture_state: "scheduled" }),
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("No transcript yet.")).toBeVisible();
    await expect(canvas.queryByText("The transcript is for the people who attended.")).toBeNull();
  },
};

/** An attendee of an ended meeting with no line: it says so, not "Listening…". */
export const EndedWithNoLines: Story = {
  parameters: { queries: queries(meeting({ source: "upload", capture_state: "ended" })) },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("No transcript lines.")).toBeVisible();
    await expect(canvas.queryByText("Listening…")).toBeNull();
    await expect(canvas.getByText("Only you can see your notes.")).toBeVisible();
  },
};
