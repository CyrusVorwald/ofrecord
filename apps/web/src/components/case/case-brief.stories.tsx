import type { Meta, StoryObj } from "@storybook/react-vite";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { type ComponentProps, useState } from "react";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";
import type { Brief, BriefDrafting } from "@/lib/brief";
import { keys } from "@/lib/keys";
import { failure, json } from "@/testing/fixtures";
import {
  CASE_ID,
  caseQueries,
  decideDraft,
  held,
  mockApi,
  never,
  PROJECT_ID,
  phone,
  release,
  settled,
  untilAnswered,
  withToaster,
} from "@/testing/stories";
import { CaseBrief } from "./case-brief";

const at = { project_id: PROJECT_ID, case_id: CASE_ID };
const metaQuery = (assistant: boolean) => [
  keys.meta(),
  { features: { assistant }, api_versions: {}, operations: [], toolsets: [], release: "dev" },
];
const briefKey = keys.brief(CASE_ID, null, null);
const SEGMENT = "0190a000-0000-7000-8000-00000000e001";
const THREAD = "0190a000-0000-7000-8000-00000000e002";
const ref = (kind: "transcript_segment" | "context_item", id: string, label: string) => ({
  id: `ref-${id}`,
  target_kind: kind,
  target_id: id,
  target_version: null,
  target_block_id: null,
  target_start: null,
  target_end: null,
  quote: null,
  label,
});
const line = (text: string, refs: ReturnType<typeof ref>[]) => ({
  type: "listItem" as const,
  attrs: { id: text },
  content: [
    {
      type: "paragraph" as const,
      attrs: {},
      content: [
        { type: "text" as const, text },
        ...refs.flatMap((r) => [
          { type: "text" as const, text: " " },
          { type: "reference" as const, attrs: r },
        ]),
      ],
    },
  ],
});
const heading = (text: string) => ({
  type: "heading" as const,
  attrs: { level: 2 as const },
  content: [{ type: "text" as const, text }],
});
const nothing = {
  type: "paragraph" as const,
  attrs: {},
  content: [{ type: "text" as const, text: "Nothing recorded." }],
};

const brief = (fields: Partial<Brief> = {}): Brief => ({
  id: "0190a000-0000-7000-8000-00000000b001",
  case_id: CASE_ID,
  outline_id: null,
  meeting_id: null,
  source_meeting_id: null,
  trigger: "transcript",
  made_at: "2026-10-20T14:02:00.000Z",
  stale: false,
  draft: {
    id: "0190a000-0000-7000-8000-00000000b101",
    status: "open",
    title: "Case brief, 20 October 2026",
    kind: "analysis",
    page_id: null,
    content: {
      type: "doc",
      content: [
        heading("What each open step needs"),
        {
          type: "bulletList",
          attrs: {},
          content: [
            line("Budget review needs a second quote; the vendor said it would come by Friday.", [
              ref("context_item", THREAD, "Outlook: Quote from Cedar & Pike, from Sam Vendor"),
            ]),
          ],
        },
        heading("What conflicts"),
        nothing,
        heading("What was said or decided"),
        {
          type: "bulletList",
          attrs: {},
          content: [
            line('The finance lead starts 31 March 2027 ("end of next quarter").', [
              ref("transcript_segment", SEGMENT, "Budget review call at 00:24"),
            ]),
          ],
        },
      ],
    },
  },
  follow_ups: [
    {
      id: "0190a000-0000-7000-8000-00000000b201",
      operation: "decide",
      confirmation: "Return Budget review with 1 ask: the second quote.",
      status: "open",
    },
    {
      id: "0190a000-0000-7000-8000-00000000b202",
      operation: "create-comment",
      confirmation: "Post the comment.",
      status: "sent",
    },
  ],
  coverage: {
    sentence:
      "Based on Case 35 at version 7: 12 history entries, 3 evidence items, 4 context items, and 18 transcript lines.",
  },
  read_outside_text: true,
  outside_text:
    "It read text written outside your organization, so what it proposes waits for you.",
  dropped_lines: 0,
  model: { adapter: "fixture", name: "fixture", version: "1" },
  ...fields,
});

const queries = (b: Brief | null, drafting: BriefDrafting = null) => [
  ...caseQueries(),
  metaQuery(true),
  [briefKey, { brief: b, drafting }],
  [
    keys.referenceTargets(CASE_ID, { kind: "transcript_segment", id: SEGMENT }),
    {
      target_kind: "transcript_segment",
      target_id: SEGMENT,
      target_version: null,
      target_block_id: null,
      label: "Budget review call at 00:24",
      detail: null,
      quotable: true,
      href: `/projects/purchasing/cases/${CASE_ID}/meetings/0190a000-0000-7000-8000-00000000f001?segment=${SEGMENT}`,
      text: "The vendor said the new finance lead starts at the end of next quarter.",
      moment: {
        meeting_id: "0190a000-0000-7000-8000-00000000f001",
        starts_ms: 24_000,
        speaker: "Dana Pike",
      },
    },
  ],
];

const meta = {
  title: "Case/Brief",
  component: CaseBrief,
  args: { at, projectSlug: "purchasing" },
  parameters: { queries: queries(brief()) },
} satisfies Meta<typeof CaseBrief>;
export default meta;
type Story = StoryObj<typeof meta>;

/** While the brief is read, a placeholder stands in, never a blank tab (clarity critique). */
export const Reading: Story = {
  parameters: { queries: queries(brief()).filter(([key]) => key !== briefKey) },
  beforeEach: () => mockApi([[/brief/, never]]),
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(canvasElement.querySelector('[aria-busy="true"] .sr-only')).toHaveTextContent(
        "Loading the brief",
      ),
    );
  },
};

/** None yet: what it reads and that it is the reader's alone, and Draft the brief. */
export const Empty: Story = {
  parameters: { queries: queries(null) },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/Only you see it until you save it/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Draft the brief" })).toBeEnabled();
  },
};

/**
 * The worker drafts the reader's brief after a meeting's transcript arrived: said quietly, and
 * Draft the brief still drafts one at once rather than wait behind a busy worker (web-9b2, owner
 * question 1).
 */
export const BeingDrafted: Story = {
  name: "Being drafted",
  parameters: { queries: queries(null, { trigger: "transcript" }) },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText(
        "Being drafted for you after a meeting's transcript arrived. It shows here once it is done.",
      ),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Draft the brief" })).toBeEnabled();
  },
};

/** The turn of a brief asked for, as its stream names it. */
const BRIEF_TURN = "0190a000-0000-7000-8000-00000000f0b1";
/** Today at 14:02 in UTC, the zone the stories read in, so the head says the time alone. */
const startedToday = () => `${new Date().toISOString().slice(0, 10)}T14:02:00.000Z`;
const asked = (): BriefDrafting => ({
  trigger: "person",
  follow_id: BRIEF_TURN,
  started_at: startedToday(),
});
const turnStream = /GET \/api\/v1\/conversations\/turns\/.*\/stream/;
const WRITTEN = "Budget review needs a second quote.";
const sse = (name: string, data: unknown, id: number) =>
  new TextEncoder().encode(`event: ${name}\nid: ${id}\ndata: ${JSON.stringify(data)}\n\n`);
/** A turn's stream: `events` at once, then, once `ended` resolves, `done` and its close. */
const turnEvents =
  (events: [string, unknown][], ended: Promise<void> = new Promise(() => {})) =>
  () =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const [i, [name, data]] of events.entries()) controller.enqueue(sse(name, data, i));
          void ended.then(() => {
            controller.enqueue(sse("done", {}, events.length));
            controller.close();
          });
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
/** The turn streams the story asked for, by line. */
const turnsFollowed: string[] = [];
const following = (answer: () => Promise<Response> | Response) => () => {
  turnsFollowed.push(BRIEF_TURN);
  return answer();
};

/** The brief as the server answers it once made, its ids as the server writes them. */
const readBack = () =>
  brief({
    trigger: "person",
    draft: {
      ...(brief().draft as NonNullable<Brief["draft"]>),
      content: {
        type: "doc",
        content: [
          heading("What was said or decided"),
          {
            type: "bulletList",
            attrs: {},
            content: [
              {
                type: "listItem",
                attrs: { id: "said-1" },
                content: [
                  {
                    type: "paragraph",
                    attrs: {},
                    content: [
                      { type: "text", text: "The finance lead starts at the end of next quarter." },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    },
  });
/** Ends the followed turn of the story that holds it. */
let endFollowed = () => {};

/**
 * A brief asked for in another tab is followed here as it is written: the head says so with when
 * it started, the text shows with Stop, and Draft again waits; at its end the brief is read again
 * and its sections show (web-9b2).
 */
export const FollowsABriefDraftedInAnotherTab: Story = {
  parameters: { queries: queries(null, asked()) },
  beforeEach: () => {
    turnsFollowed.length = 0;
    let end = () => {};
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    endFollowed = end;
    mockApi([
      [turnStream, following(turnEvents([["text", { type: "text", delta: WRITTEN }]], ended))],
      [/GET .*\/briefs\/latest/, () => json(200, { brief: readBack(), drafting: null })],
    ]);
  },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText(
        "Drafting at your request, started at 14:02. The assistant is reading the case.",
      ),
    ).toBeVisible();
    await expect(await canvas.findByText(WRITTEN)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Drafting" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(canvas.getByRole("button", { name: "Stop" })).toBeVisible();
    endFollowed();
    await expect(await canvas.findByText(/end of next quarter/)).toBeVisible();
    await expect(canvas.getByRole("status")).toHaveTextContent(
      /^Drafted by the assistant for you,/,
    );
    await expect(canvas.getByRole("button", { name: "Draft again" })).toBeEnabled();
    await expect(turnsFollowed).toEqual([BRIEF_TURN]);
  },
};
/**
 * A brief asked for elsewhere whose turn the server no longer follows, as after a restart, says
 * the draft stopped, and Draft the brief drafts again; the read that still names it does not
 * follow it twice (web-9b2, owner question 2).
 */
export const FollowedDraftStopped: Story = {
  parameters: { queries: queries(null, asked()) },
  beforeEach: () => {
    turnsFollowed.length = 0;
    mockApi([
      [
        turnStream,
        following(() =>
          json(404, failure("not_found", "That answer is no longer being followed.")),
        ),
      ],
      [/GET .*\/briefs\/latest/, () => json(200, { brief: null, drafting: asked() })],
    ]);
  },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText("The draft started at 14:02 stopped before it finished."),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Draft the brief" })).toBeEnabled();
    await untilAnswered(/GET .*\/briefs\/latest/);
    await expect(turnsFollowed).toEqual([BRIEF_TURN]);
  },
};

/** The story's query client, kept for a play that reads the brief again as an event would. */
let kept: QueryClient | undefined;
function KeepClient() {
  kept = useQueryClient();
  return null;
}

/**
 * This tab's own draft, read back from the server while it drafts (its Drafts are told as they
 * are made), is never followed a second time nor said as one from elsewhere (web-9b2).
 */
export const OwnDraftIsNotFollowedAgain: Story = {
  parameters: { queries: queries(null) },
  render: (args) => (
    <>
      <KeepClient />
      <CaseBrief {...args} />
    </>
  ),
  beforeEach: () => {
    turnsFollowed.length = 0;
    mockApi([
      [
        /POST .*\/briefs\/stream/,
        turnEvents([
          ["turn", { turn_id: BRIEF_TURN }],
          ["text", { type: "text", delta: WRITTEN }],
        ]),
      ],
      [/GET .*\/briefs\/latest/, () => json(200, { brief: null, drafting: asked() })],
      [turnStream, following(turnEvents([]))],
    ]);
  },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Draft the brief" }));
    await expect(await canvas.findByText(WRITTEN)).toBeVisible();
    await kept?.invalidateQueries({ queryKey: briefKey });
    await untilAnswered(/GET .*\/briefs\/latest/);
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "Drafting. The assistant is reading the case.",
    );
    // Stopped, it is not followed either, though the read still names it, as the server does until
    // the stopped turn ends its row; the head says nothing is being drafted, and this tab keeps no
    // turn for the next story to come back to.
    await userEvent.click(canvas.getByRole("button", { name: "Stop" }));
    await settled();
    await expect(turnsFollowed).toEqual([]);
    await expect(canvas.getByRole("status")).toHaveTextContent(/Only you see it until you save it/);
    await expect(canvas.getByRole("button", { name: "Draft the brief" })).toBeEnabled();
  },
};

/**
 * A draft followed from another tab and stopped here is no longer said as being drafted, though
 * the read still names it until the server ends its row (web-9b2, diff review M1).
 */
export const StopsADraftFollowedFromAnotherTab: Story = {
  parameters: { queries: queries(null, asked()) },
  beforeEach: () => {
    turnsFollowed.length = 0;
    mockApi([
      [turnStream, following(turnEvents([["text", { type: "text", delta: WRITTEN }]]))],
      [/GET .*\/briefs\/latest/, () => json(200, { brief: null, drafting: asked() })],
    ]);
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(WRITTEN)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Stop" }));
    await settled();
    await expect(canvas.getByRole("status")).toHaveTextContent(/Only you see it until you save it/);
    await expect(canvas.getByRole("button", { name: "Draft the brief" })).toBeEnabled();
    await expect(turnsFollowed).toEqual([BRIEF_TURN]);
  },
};

/** A brief made when a transcript arrived: its sections, Nothing recorded, follow-ups, coverage. */
export const Drafted: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/when a meeting's transcript arrived/)).toBeVisible();
    await expect(canvas.getByText("Nothing recorded.")).toBeVisible();
    await expect(canvas.getByText(/end of next quarter/)).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Review" })).toBeVisible();
    await expect(canvas.getByText("Sent")).toBeVisible();
    await expect(canvas.getByText(/read text written outside your organization/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Save as page" })).toBeVisible();
  },
};

/**
 * An open follow-up reads as its confirmation, then Review, a link to its Draft's page, where what
 * it sends and to whom is shown before it is sent, then Discard; it is never sent from the brief
 * (docs/client/case-page.md, The case brief; quality web-9, C-7).
 */
export const FollowUpReviewOpensItsDraft: Story = {
  play: async ({ canvas }) => {
    const section = within(await canvas.findByRole("region", { name: "Follow-ups" }));
    const row = section
      .getByText("Return Budget review with 1 ask: the second quote.")
      .closest("li") as HTMLElement;
    const review = within(row).getByRole("link", { name: "Review" });
    await expect(review).toHaveAttribute("href", "/drafts/0190a000-0000-7000-8000-00000000b201");
    await expect(within(row).getAllByRole("link")).toEqual([review]);
    await expect(within(row).getByRole("button", { name: "Discard" })).toBeVisible();
    await expect(section.queryByRole("button", { name: "Send" })).toBeNull();
  },
};

const BRIEF_DRAFT = "0190a000-0000-7000-8000-00000000b101";

/**
 * Save as page fails on the server after the Draft is read as it stands: the sentence and its
 * reference under Save as page, which names them, not a bare line at the top of the tab (quality
 * web-9, C-4). A 500 is tried again once, about a second later, before it shows.
 */
export const SaveAsPageFailed: Story = {
  decorators: [withToaster],
  beforeEach: () =>
    mockApi([
      [/GET \/api\/v1\/drafts\/[^/?]+$/, () => json(200, decideDraft(BRIEF_DRAFT))],
      [
        /POST \/api\/v1\/drafts\/[^/]+\/send$/,
        () =>
          json(500, {
            error: {
              code: "internal",
              message: "Sentinel the page could not be saved.",
              request_id: "req-save",
            },
          }),
      ],
    ]),
  play: async ({ canvas }) => {
    const save = await canvas.findByRole("button", { name: "Save as page" });
    await userEvent.click(save);
    await waitFor(() => expect(save).toHaveAttribute("aria-describedby"));
    const described = document.getElementById(save.getAttribute("aria-describedby") ?? "");
    await expect(described).toHaveTextContent("Sentinel the page could not be saved.");
    await expect(described).toHaveTextContent("Reference req-save");
    await expect(within(described as HTMLElement).getByRole("alert")).toBeVisible();
    // Said once, under the button, while the tab is shown: no toast says it again.
    await settled();
    const said = screen.getAllByText(/Sentinel the page could not be saved\./);
    await expect(said).toHaveLength(1);
    await expect(described?.contains(said[0] as Node)).toBe(true);
  },
};

/** The brief until "Leave the tab" is pressed, as the reader going to another tab unmounts it. */
function UntilLeft(props: ComponentProps<typeof CaseBrief>) {
  const [shown, setShown] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setShown(false)}>
        Leave the tab
      </button>
      {shown && <CaseBrief {...props} />}
    </>
  );
}

/**
 * Save as page pressed, then the tab left before the Draft is read: the read fails, and with its
 * button gone the failure is said in a toast, as a write's is (quality web-9, C-4, review).
 */
export const SaveAsPageReadFailsAfterLeaving: Story = {
  decorators: [withToaster],
  render: (args) => <UntilLeft {...args} />,
  beforeEach: () =>
    mockApi([
      [
        /GET \/api\/v1\/drafts\/[^/?]+$/,
        held(() => json(404, failure("not_found", "Sentinel the draft is gone."))),
      ],
    ]),
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Save as page" }));
    await userEvent.click(canvas.getByRole("button", { name: "Leave the tab" }));
    await expect(canvas.queryByRole("button", { name: "Save as page" })).toBeNull();
    release();
    await expect(await screen.findByText("Sentinel the draft is gone.")).toBeVisible();
  },
};

/**
 * A server that refuses every Discard, the Draft already sent elsewhere, a conflict as the service
 * answers it (`discardDraft`, packages/service/src/drafts/operations.ts).
 */
const refuseDiscard = () =>
  mockApi([
    [
      /POST \/api\/v1\/drafts\/[^/]+\/discard$/,
      () =>
        json(409, {
          error: {
            code: "conflict",
            message: "Sentinel this draft was already sent.",
            request_id: "req-discard",
          },
        }),
    ],
  ]);

/** Presses the brief's own Discard, in its foot: the foot. */
async function discardBrief(canvas: ReturnType<typeof within>) {
  const foot = within(
    (await canvas.findByText(/^Based on Case 35/)).closest("footer") as HTMLElement,
  );
  await userEvent.click(foot.getByRole("button", { name: "Discard" }));
  return foot;
}

/** What every refused Discard of a Draft says. */
const NOT_DISCARDED = "The draft was not discarded: it was sent first, here or in another tab.";

/**
 * A follow-up's Discard refused: said under that Discard, not at the head of the tab (quality
 * web-9, C-4), as what happened (quality web-9b, 5), with focus back on it (review M1).
 */
export const DiscardRefused: Story = {
  beforeEach: refuseDiscard,
  play: async ({ canvas }) => {
    const section = within(await canvas.findByRole("region", { name: "Follow-ups" }));
    const row = section
      .getByText("Return Budget review with 1 ask: the second quote.")
      .closest("li") as HTMLElement;
    const discard = within(row).getByRole("button", { name: "Discard" });
    await userEvent.click(discard);
    // Said as what happened, as every Discard of a Draft says it (quality web-9b, 5), under the
    // Discard drawn again, which takes focus back so the refusal is reached.
    await expect(await within(row).findByRole("alert")).toHaveTextContent(NOT_DISCARDED);
    const again = within(row).getByRole("button", { name: "Discard" });
    await expect(again).toBeVisible();
    await expect(again).toHaveAccessibleDescription(/not discarded/);
    await waitFor(() => expect(again).toHaveFocus());
  },
};

/**
 * The brief's Discard refused: Save as page and Discard come back with the refusal under Discard,
 * which takes focus back from Draft again (quality web-9b, 5, review M1).
 */
export const BriefDiscardRefused: Story = {
  beforeEach: refuseDiscard,
  play: async ({ canvas }) => {
    const foot = await discardBrief(canvas);
    await expect(await foot.findByRole("alert")).toHaveTextContent(NOT_DISCARDED);
    const again = foot.getByRole("button", { name: "Discard" });
    await expect(again).toHaveAccessibleDescription(/not discarded/);
    await waitFor(() => expect(again).toHaveFocus());
  },
};

const FOLLOW_UP = "0190a000-0000-7000-8000-00000000b201";
/** The discards and restores the story sent, by line. */
const draftWrites: string[] = [];

/**
 * A server that remembers whether it holds the Draft `draftId` discarded: a discard or restore of
 * it answers the Draft so, and the brief is read with it so.
 */
const discarding = (draftId: string) => () => {
  draftWrites.length = 0;
  let status: "open" | "discarded" = "open";
  const shown = () => {
    const b = brief();
    if (draftId === BRIEF_DRAFT)
      return brief({ draft: { ...(b.draft as NonNullable<Brief["draft"]>), status } });
    return brief({
      follow_ups: b.follow_ups.map((f) => (f.id === draftId ? { ...f, status } : f)),
    });
  };
  mockApi([
    [
      /POST \/api\/v1\/drafts\/[^/]+\/(discard|restore)$/,
      (request) => {
        const path = new URL(request.url).pathname;
        draftWrites.push(`POST ${path}`);
        status = path.endsWith("/discard") ? "discarded" : "open";
        return json(200, decideDraft(draftId, { status }));
      },
    ],
    [/GET .*\/briefs\/latest/, () => json(200, { brief: shown(), drafting: null })],
  ]);
};

/** The toasts' region. */
const toasts = () => within(document.body).getByRole("region", { name: "Notifications" });

/**
 * The brief's Discard is done at once, with Undo in a toast, as a Draft's page discards (quality
 * web-9b, 5): Save as page and Discard go, the head offers Draft again; Undo restores the Draft
 * and puts focus back on Discard.
 */
export const DiscardWithUndo: Story = {
  decorators: [withToaster],
  beforeEach: discarding(BRIEF_DRAFT),
  play: async ({ canvas }) => {
    const foot = await discardBrief(canvas);
    await expect(canvas.queryByRole("button", { name: "Save as page" })).toBeNull();
    await expect(foot.queryByRole("button", { name: "Discard" })).toBeNull();
    await waitFor(() => expect(canvas.getByRole("button", { name: "Draft again" })).toHaveFocus());
    const toast = await within(toasts()).findByRole("dialog", { name: "Discarded the brief" });
    await waitFor(() =>
      expect(draftWrites).toEqual([`POST /api/v1/drafts/${BRIEF_DRAFT}/discard`]),
    );
    await userEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(draftWrites.at(-1)).toBe(`POST /api/v1/drafts/${BRIEF_DRAFT}/restore`),
    );
    const again = await foot.findByRole("button", { name: "Discard" });
    await waitFor(() => expect(again).toHaveFocus());
  },
};

/**
 * A follow-up's Discard is done at once, with Undo in a toast: its row reads Discarded, and Undo
 * puts its Discard back with focus on it (quality web-9b, 5).
 */
export const FollowUpDiscardWithUndo: Story = {
  decorators: [withToaster],
  beforeEach: discarding(FOLLOW_UP),
  play: async ({ canvas }) => {
    const section = within(await canvas.findByRole("region", { name: "Follow-ups" }));
    const row = within(
      section
        .getByText("Return Budget review with 1 ask: the second quote.")
        .closest("li") as HTMLElement,
    );
    await userEvent.click(row.getByRole("button", { name: "Discard" }));
    await expect(row.getByText("Discarded")).toBeVisible();
    await expect(row.queryByRole("button", { name: "Discard" })).toBeNull();
    await waitFor(() => expect(row.getByText("Discarded")).toHaveFocus());
    const toast = await within(toasts()).findByRole("dialog", { name: "Discarded the follow-up" });
    await userEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(draftWrites.at(-1)).toBe(`POST /api/v1/drafts/${FOLLOW_UP}/restore`),
    );
    const again = await row.findByRole("button", { name: "Discard" });
    await waitFor(() => expect(again).toHaveFocus());
  },
};

/** "Why is this here" opens the transcript line a line rests on, quoted as it reads now. */
export const WhyIsThisHere: Story = {
  play: async ({ canvas, canvasElement }) => {
    const lines = await canvas.findAllByRole("button", { name: "Why is this here" });
    await userEvent.click(lines[1] as HTMLElement);
    const body = within(canvasElement.ownerDocument.body);
    const quote = await body.findByText(/starts at the end of next quarter/);
    await waitFor(() => expect(quote).toBeVisible());
    await expect(body.getAllByText("Budget review call at 00:24")[0]).toBeVisible();
    await expect(body.getByText("Dana Pike")).toBeVisible();
    // The moment opens where every citation of the line opens: the meeting at that segment.
    await expect(body.getByRole("link", { name: /in the transcript/ })).toHaveAttribute(
      "href",
      expect.stringContaining(`?segment=${SEGMENT}`),
    );
  },
};

/** The brief, with the cited transcript line not yet read. */
const unread = queries(brief()).filter(([key]) => !JSON.stringify(key).includes(SEGMENT));

/** Asks why the second line is here, and returns the page body its answer opens in. */
const askWhy = async (canvas: ReturnType<typeof within>, canvasElement: HTMLElement) => {
  const lines = await canvas.findAllByRole("button", { name: "Why is this here" });
  await userEvent.click(lines[1] as HTMLElement);
  return within(canvasElement.ownerDocument.body);
};

/** A source read that fails on the connection says why, not that the source is unavailable. */
export const WhyIsThisHereOffline: Story = {
  parameters: { queries: unread },
  beforeEach: () =>
    mockApi([
      [/GET .*\/reference-targets\//, () => Promise.reject(new TypeError("Failed to fetch"))],
    ]),
  play: async ({ canvas, canvasElement }) => {
    const body = await askWhy(canvas, canvasElement);
    const alert = await body.findByRole("alert", {}, { timeout: 4000 });
    // Waited for: the layer fades in from transparent, which a check at once can catch.
    await waitFor(() => expect(alert).toBeVisible());
    await expect(body.queryByText("Source unavailable")).toBeNull();
  },
};

/** A source gone since, or no longer the reader's, is unavailable. */
export const WhyIsThisHereGone: Story = {
  parameters: { queries: unread },
  beforeEach: () =>
    mockApi([
      [/GET .*\/reference-targets\//, () => json(404, failure("not_found", "That was not found."))],
    ]),
  play: async ({ canvas, canvasElement }) => {
    const body = await askWhy(canvas, canvasElement);
    const note = await body.findByText("Source unavailable", {}, { timeout: 4000 });
    await waitFor(() => expect(note).toBeVisible());
    await expect(body.queryByRole("alert")).toBeNull();
  },
};

/** Something it read changed: it says so, and Draft again stands out. */
export const Stale: Story = {
  parameters: { queries: queries(brief({ stale: true })) },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/has changed since this brief/)).toBeVisible();
  },
};

/** Saved as a page: a link to it, nothing left to save. */
export const Saved: Story = {
  parameters: {
    queries: queries(
      brief({
        draft: {
          ...(brief().draft as NonNullable<Brief["draft"]>),
          status: "sent",
          page_id: "0190a000-0000-7000-8000-00000000b301",
        },
      }),
    ),
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("link", { name: /Saved as a page/ })).toBeVisible();
  },
};

/** Where no text adapter serves the deployment, it says so. */
export const Unavailable: Story = {
  parameters: {
    queries: [...caseQueries(), metaQuery(false), [briefKey, { brief: null, drafting: null }]],
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/unavailable in this deployment/)).toBeVisible();
  },
};

/** On a phone, "Why is this here" shows at rest, since there is no hover. */
export const Phone: Story = {
  globals: phone,
  play: async ({ canvas }) => {
    const [first] = await canvas.findAllByRole("button", { name: "Why is this here" });
    await expect(first).toBeVisible();
  },
};
