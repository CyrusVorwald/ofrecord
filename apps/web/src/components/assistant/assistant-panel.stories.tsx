import type { Meta, StoryObj } from "@storybook/react-vite";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";
import { latestConversation, type Turn } from "@/lib/assistant";
import { keys } from "@/lib/keys";
import { forgetBrowser } from "@/lib/remembered";
import { failure, json } from "@/testing/fixtures";
import {
  CASE_ID,
  comment,
  held,
  mockApi,
  PROJECT_ID,
  phone,
  release,
  session,
  untilAnswered,
} from "@/testing/stories";
import { AssistantAnswer } from "./assistant-answer";
import { Conversation } from "./conversation";

const scope = { kind: "case" as const, project_id: PROJECT_ID, case_id: CASE_ID };
const evidenceSource = {
  target_kind: "evidence" as const,
  target_id: "0190a000-0000-7000-8000-00000000e001",
  target_version: null,
  target_block_id: null,
  hash: "a".repeat(64),
  label: "Desk quote, version 2",
  case_id: CASE_ID,
  project_id: PROJECT_ID,
  outside_author: null,
  standing: "current" as const,
  newer_label: null,
  href: `/projects/operations/cases/${CASE_ID}?tab=evidence`,
  moment: null,
};

/** An answer as the server stores it: two cited sentences, the coverage note, and the work log. */
const answer = (fields: Partial<Turn> = {}): Turn => ({
  id: "0190a000-0000-7000-8000-00000000a002",
  role: "assistant",
  status: "completed",
  text: "The quote is from Acme Ltd. Its total is 1,200.00 USD. Approval still waits on you.",
  citations: [
    { start: 0, end: 54, sources: [evidenceSource] },
    {
      start: 55,
      end: 83,
      sources: [
        {
          ...evidenceSource,
          target_kind: "case_requirement",
          target_id: "0190a000-0000-7000-8000-00000000b001",
          label: "Approval on case 35",
        },
      ],
    },
  ],
  coverage: {
    sentence:
      "Based on Case 35 at version 12: 14 history entries, 6 evidence items, 2 decisions, and 3 comments.",
    read: [],
    case_versions: [],
  },
  work_log: [
    { operation: "get-case", sentence: "Read Case 35", outcome: "read", ids: [], ms: 40 },
    {
      operation: "get-rendition",
      sentence: "Read the text of Desk quote, version 2",
      outcome: "read",
      ids: [],
      ms: 12,
    },
  ],
  drafts: [],
  read_outside_text: false,
  outside_text: null,
  share: { allowed: true, blocker: null },
  model: { adapter: "fixture", name: "fixture", version: "1" },
  worked_ms: 8000,
  created_at: "2026-10-15T12:00:00.000Z",
  ...fields,
});
const asked = (text: string): Turn => ({
  ...answer(),
  id: "0190a000-0000-7000-8000-00000000a001",
  role: "person",
  status: "completed",
  text,
  citations: [],
  coverage: null,
  work_log: [],
  share: null,
  model: null,
  worked_ms: 0,
});
const meta = (assistant: boolean) => [
  keys.meta(),
  { features: { assistant }, api_versions: {}, operations: [], toolsets: [], release: "dev" },
];
/** The reader, signed in as the shell has them: Share draws its pending comment as theirs. */
const reader = [keys.session(), session()];
const conversation = (turns: Turn[]) => [
  keys.conversations({ case_id: CASE_ID }),
  {
    id: "0190a000-0000-7000-8000-00000000c001",
    scope,
    title: "What is missing?",
    updated_at: "2026-10-15T12:00:00.000Z",
    turns,
  },
];

const shell = { projectSlug: "operations" };
const PARTY_ID = "0190a000-0000-7000-8000-0000000000dd";

export default {
  title: "Assistant/Conversation",
  component: Conversation,
  args: { scope, ...shell },
  parameters: { queries: [reader] },
  // A turn an earlier story left followed would be come back to; each story starts with none.
  beforeEach: () => forgetBrowser(),
  decorators: [
    (Story) => (
      <div className="flex h-dvh max-w-sm flex-col border-l">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Conversation>;
type Story = StoryObj<typeof Conversation>;

/** No text completion in this deployment: it says so, and offers no field. */
export const Unavailable: Story = {
  parameters: { queries: [reader, meta(false)] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText("The assistant is unavailable in this deployment.");
    expect(canvas.queryByRole("textbox")).toBeNull();
  },
};

/** Nothing asked yet: what it can do, and the field. */
export const Empty: Story = {
  parameters: { queries: [reader, meta(true), [keys.conversations({ case_id: CASE_ID }), null]] },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole("textbox", { name: "Ask the assistant" });
  },
};

/** Whether the reads of the conversation fail, as a server that cannot answer them. */
let readsFail = true;
/** `list-conversations` and `get-conversation`, failing with 500 while `readsFail` says so. */
const conversationReads: Parameters<typeof mockApi>[0] = [
  [
    /GET \/api\/v1\/conversations\?/,
    () =>
      readsFail
        ? json(500, failure("internal", "Sentinel the conversation could not be read."))
        : json(200, { items: [conversation([])[1]], next_cursor: null }),
  ],
  [
    /GET \/api\/v1\/conversations\/[^/?]+$/,
    () => json(200, conversation([asked("What is missing?"), answer()])[1]),
  ],
];

/** The conversation's answer shown, no word that it could not be read, and Ask ready. */
async function expectShownAndReady(canvas: ReturnType<typeof within>) {
  await expect(canvas.getByText(/Based on Case 35 at version 12/)).toBeVisible();
  await expect(canvas.queryByText("The conversation could not be loaded")).toBeNull();
  await expect(canvas.getByRole("button", { name: "Ask" })).not.toHaveAttribute(
    "aria-disabled",
    "true",
  );
}

/** No word that the conversation is empty, no suggested questions, and Ask waiting. */
async function expectNothingOfferedAndAskWaits(canvas: ReturnType<typeof within>) {
  await expect(canvas.queryByRole("list", { name: "Suggested questions" })).toBeNull();
  await expect(canvas.queryByText(/Ask what this case still needs/)).toBeNull();
  await expect(canvas.getByRole("button", { name: "Ask" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
}

/** The story's query client, kept for a play that waits on a read's state the page does not show. */
let kept: QueryClient | undefined;
function KeepClient() {
  kept = useQueryClient();
  return null;
}

/**
 * The conversation could not be read: it says so, with Try again, in place of what it can do, and
 * Ask waits, so no question starts a second conversation beside the one unread (f-4). Try again
 * reads it.
 */
export const ConversationReadFails: Story = {
  parameters: { queries: [reader, meta(true)] },
  beforeEach: () => {
    readsFail = true;
    mockApi(conversationReads);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText("The conversation could not be loaded", {}, { timeout: 4000 });
    // Under the pane's own heading, a level below it.
    await expect(
      canvas.getByRole("heading", { level: 3, name: "The conversation could not be loaded" }),
    ).toBeVisible();
    await expectNothingOfferedAndAskWaits(canvas);
    readsFail = false;
    await userEvent.click(canvas.getByRole("button", { name: "Try again" }));
    await canvas.findByText(/Based on Case 35 at version 12/);
    await expectShownAndReady(canvas);
  },
};

/**
 * While the conversation is still being read, nothing says it is empty: no hint and no suggested
 * questions, and Ask waits. Once it is read and holds no turns, both show.
 */
export const HintOnceRead: Story = {
  parameters: { queries: [reader, meta(true)] },
  beforeEach: () =>
    mockApi([
      [/GET \/api\/v1\/conversations\?/, held(() => json(200, { items: [], next_cursor: null }))],
    ]),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("textbox", { name: "Ask the assistant" });
    await expectNothingOfferedAndAskWaits(canvas);
    release();
    await canvas.findByRole("list", { name: "Suggested questions" });
    await expect(canvas.getByText(/Ask what this case still needs/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Ask" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  },
};

/**
 * A conversation already shown whose read again fails, as after an answer, keeps its turns, and
 * Ask stays ready (f-4).
 */
export const ReadAgainFails: Story = {
  parameters: {
    queries: [reader, meta(true), conversation([asked("What is missing?"), answer()])],
  },
  render: (args) => (
    <>
      <KeepClient />
      <Conversation {...args} />
    </>
  ),
  beforeEach: () => {
    readsFail = true;
    mockApi([
      ...conversationReads,
      [
        /POST \/api\/v1\/conversations\/ask\/stream/,
        streaming([
          ["turn", { turn_id: TURN }],
          ["done", {}],
        ]),
      ],
    ]);
  },
  play: async ({ canvasElement }) => {
    const canvas = await askIn(canvasElement);
    await untilAnswered(/GET \/api\/v1\/conversations\?/, 2);
    // The read again has failed, not only been answered, before the page is judged.
    await waitFor(() =>
      expect(kept?.getQueryState(latestConversation(scope).queryKey)?.status).toBe("error"),
    );
    await expectShownAndReady(canvas);
  },
};

/** Empty on a party's cases, it says what it can do in their words, not a case's (f-5). */
export const EmptyOnAParty: Story = {
  args: { scope: { kind: "party", record_id: PARTY_ID } },
  parameters: {
    queries: [reader, meta(true), [keys.conversations({ record_id: PARTY_ID }), null]],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText(
      "Ask what these cases still need, what a document says, or what was decided before. Answers cite what they rest on.",
    );
    await expect(canvas.queryByText(/this case/)).toBeNull();
  },
};

/** A cited answer: each run numbered, its sources listed and linked, the note, and the folded log. */
export const Answered: Story = {
  parameters: {
    queries: [reader, meta(true), conversation([asked("What is missing?"), answer()])],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const link = await canvas.findByRole("link", { name: "Evidence: Desk quote, version 2" });
    expect(link.getAttribute("href")).toContain("tab=evidence");
    await canvas.findByText(/Based on Case 35 at version 12/);
    await userEvent.click(canvas.getByRole("button", { name: "Worked for 8 seconds" }));
    await canvas.findByText("Read the text of Desk quote, version 2");
  },
};

/** Types a question and presses Ask, as a reader does. */
async function askIn(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  await userEvent.type(await canvas.findByRole("textbox"), "What is missing?");
  await userEvent.click(canvas.getByRole("button", { name: "Ask" }));
  return canvas;
}

/**
 * A stream that sends `events`, each with its sequence as its id, and then stays open, as a turn
 * still being worked does, or closes, as a dropped connection does.
 */
const streaming =
  (events: [string, unknown][], close = false, from = 0) =>
  () =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const [i, [name, data]] of events.entries())
            controller.enqueue(
              new TextEncoder().encode(
                `event: ${name}\nid: ${from + i}\ndata: ${JSON.stringify(data)}\n\n`,
              ),
            );
          if (close) controller.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
const TURN = "0190a000-0000-7000-8000-00000000f001";

/**
 * Followed as it is worked: the question, each read, and the text so far, uncited and labelled the
 * assistant's, with Stop in place of Ask; nothing of the record shows before the server keeps it.
 */
export const Streaming: Story = {
  parameters: { queries: [reader, meta(true), [keys.conversations({ case_id: CASE_ID }), null]] },
  beforeEach: () =>
    mockApi([
      [
        /POST \/api\/v1\/conversations\/ask\/stream/,
        streaming([
          ["turn", { turn_id: TURN }],
          ["work", { type: "work", sentence: "Read Case 35" }],
          ["round", { type: "round" }],
          ["text", { type: "text", delta: "The quote is from " }],
          ["text", { type: "text", delta: "Acme Ltd." }],
        ]),
      ],
    ]),
  play: async ({ canvasElement }) => {
    const canvas = await askIn(canvasElement);
    await canvas.findByText("The quote is from Acme Ltd.");
    await canvas.findByText("Read Case 35");
    await canvas.findByRole("button", { name: "Stop" });
    expect(canvas.queryByRole("link")).toBeNull();
  },
};

/** Sends the next lines of the answer being followed, once its stream is open. */
let feed: ((lines: number) => void) | undefined;
/** A stream that sends the turn and its round, then each line `feed` asks for, and stays open. */
const fedStream = () =>
  new Response(
    new ReadableStream({
      start(controller) {
        let id = 0;
        let line = 0;
        const send = (name: string, data: unknown) =>
          controller.enqueue(
            new TextEncoder().encode(
              `event: ${name}\nid: ${id++}\ndata: ${JSON.stringify(data)}\n\n`,
            ),
          );
        send("turn", { turn_id: TURN });
        send("round", { type: "round" });
        feed = (lines) => {
          for (let i = 0; i < lines; i++)
            send("text", { type: "text", delta: `Line ${++line} of the answer.\n` });
        };
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );

/** How far the conversation's scroller is from its end. */
const fromEnd = (scroller: HTMLElement) =>
  scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
/** Once the conversation overflows and is followed to its end, the reader scrolls up by the wheel. */
async function scrollUpFromTheEnd(scroller: HTMLElement) {
  await waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight));
  await waitFor(() => expect(fromEnd(scroller)).toBeLessThanOrEqual(16));
  scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -200, bubbles: true }));
  scroller.scrollTop -= 200;
  await nextFrame();
}

/**
 * The answer's end is followed as it is written while the reader is at the end (f-2), as Claude's
 * conversation follows; the reader's own scroll up stops it, the answer growing below them, and
 * scrolling back to the end follows again.
 */
export const FollowsTheAnswerUntilScrolledUp: Story = {
  parameters: { queries: [reader, meta(true), [keys.conversations({ case_id: CASE_ID }), null]] },
  beforeEach: () => {
    feed = undefined;
    mockApi([[/POST \/api\/v1\/conversations\/ask\/stream/, fedStream]]);
  },
  play: async ({ canvasElement }) => {
    const canvas = await askIn(canvasElement);
    await canvas.findByRole("button", { name: "Stop" });
    await waitFor(() => expect(feed).toBeDefined());
    // The element that scrolls the turns: the list itself, or what holds it.
    const turns = canvasElement.querySelector("ol") as HTMLElement;
    const scroller = [turns, turns.parentElement as HTMLElement].find(
      (element) => getComputedStyle(element).overflowY === "auto",
    ) as HTMLElement;
    feed?.(40);
    await canvas.findByText(/Line 40 of the answer/);
    await scrollUpFromTheEnd(scroller);
    const left = scroller.scrollTop;
    feed?.(10);
    await canvas.findByText(/Line 50 of the answer/);
    await nextFrame();
    await expect(scroller.scrollTop).toBe(left);
    await expect(fromEnd(scroller)).toBeGreaterThan(16);
    // Back at the end, it follows again.
    scroller.scrollTop = scroller.scrollHeight;
    await nextFrame();
    feed?.(10);
    await canvas.findByText(/Line 60 of the answer/);
    await waitFor(() => expect(fromEnd(scroller)).toBeLessThanOrEqual(16));
  },
};

/**
 * Asking follows the end again wherever the reader had scrolled, as Claude's conversation scrolls
 * to its end on a send: the new question and its answer are followed as they are written.
 */
export const FollowsAgainOnAsk: Story = {
  parameters: {
    queries: [
      reader,
      meta(true),
      conversation([
        asked("What is missing?"),
        answer({
          text: Array.from({ length: 120 }, (_, i) => `Line ${i + 1} of the stored answer.`).join(
            "\n",
          ),
          citations: [],
        }),
      ]),
    ],
  },
  beforeEach: () => {
    feed = undefined;
    mockApi([[/POST \/api\/v1\/conversations\/ask\/stream/, fedStream]]);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText(/Line 120 of the stored answer/);
    const scroller = canvas.getByRole("region", { name: "The conversation" });
    // The reader scrolls up to read the earlier answer.
    await scrollUpFromTheEnd(scroller);
    await expect(fromEnd(scroller)).toBeGreaterThan(16);
    await userEvent.type(canvas.getByRole("textbox"), "And who approves?{Enter}");
    await canvas.findByRole("button", { name: "Stop" });
    await waitFor(() => expect(feed).toBeDefined());
    feed?.(5);
    await canvas.findByText(/Line 5 of the answer/);
    await waitFor(() => expect(fromEnd(scroller)).toBeLessThanOrEqual(16));
  },
};

let askedText: unknown;

/**
 * Enter asks and Shift with Enter adds a line, as every chat box (daily walkthrough D-18); the
 * field says so under it.
 */
export const EnterAsks: Story = {
  parameters: { queries: [reader, meta(true), [keys.conversations({ case_id: CASE_ID }), null]] },
  beforeEach: () => {
    askedText = undefined;
    mockApi([
      [
        /POST \/api\/v1\/conversations\/ask\/stream/,
        (_request, body) => {
          askedText = body.text;
          return streaming([["turn", { turn_id: TURN }]])();
        },
      ],
    ]);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const box = await canvas.findByRole("textbox");
    await expect(box).toHaveAccessibleDescription("Enter to ask, Shift with Enter for a new line.");
    await userEvent.type(box, "What is missing?{Shift>}{Enter}{/Shift}And why?");
    await expect(askedText).toBeUndefined();
    // The Enter that ends an input method's word, as Safari sends it, is the method's (review S9).
    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
    // On a touch screen alone, Enter adds a line and Ask sends.
    const media = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      ...media.call(window, query),
      matches: query.includes("pointer: coarse"),
    })) as typeof window.matchMedia;
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13 });
    window.matchMedia = media;
    await expect(askedText).toBeUndefined();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(askedText).toBe("What is missing?\nAnd why?"));
    await canvas.findByRole("button", { name: "Stop" });
  },
};

/** What the page asked again after a drop: from the last event it heard, by `Last-Event-ID`. */
let cameBackFrom: string | null = null;
let stoppedTurn: string | null = null;

/**
 * The connection drops mid-answer: the page comes back to the turn from the last event it heard
 * and goes on with the same answer, never starting it again.
 */
export const Reattached: Story = {
  parameters: { queries: [reader, meta(true), [keys.conversations({ case_id: CASE_ID }), null]] },
  beforeEach: () => {
    cameBackFrom = null;
    mockApi([
      [
        /POST \/api\/v1\/conversations\/ask\/stream/,
        streaming(
          [
            ["turn", { turn_id: TURN }],
            ["round", { type: "round" }],
            ["text", { type: "text", delta: "The quote is from " }],
          ],
          true,
        ),
      ],
      [
        /GET \/api\/v1\/conversations\/turns\/.*\/stream/,
        (request) => {
          cameBackFrom = request.headers.get("last-event-id");
          return streaming([["text", { type: "text", delta: "Acme Ltd." }]], false, 3)();
        },
      ],
    ]);
  },
  play: async ({ canvasElement }) => {
    const canvas = await askIn(canvasElement);
    await canvas.findByText("The quote is from Acme Ltd.", {}, { timeout: 4000 });
    expect(cameBackFrom).toBe("2");
  },
};

/** The first answer's stream drops at once, and coming back finds the turn forgotten. */
const lostRoutes: Parameters<typeof mockApi>[0] = [
  [/POST \/api\/v1\/conversations\/ask\/stream/, streaming([["turn", { turn_id: TURN }]], true)],
  [
    /GET \/api\/v1\/conversations\/turns\/.*\/stream/,
    () =>
      Response.json(
        {
          error: {
            code: "not_found",
            message:
              "That answer is no longer being followed. If it is not in the conversation, ask again.",
            request_id: null,
          },
        },
        { status: 404 },
      ),
  ],
];

/**
 * OfRecord restarted mid-answer: coming back finds the turn no longer followed, so the page says
 * so in the server's words and puts the question back in the box to ask again.
 */
export const Lost: Story = {
  parameters: { queries: [reader, meta(true), [keys.conversations({ case_id: CASE_ID }), null]] },
  beforeEach: () => mockApi(lostRoutes),
  play: async ({ canvasElement }) => {
    const canvas = await askIn(canvasElement);
    await canvas.findByText(/Your question is back in the box/, {}, { timeout: 4000 });
    expect(canvas.getByRole("textbox")).toHaveValue("What is missing?");
  },
};

/**
 * Stop ends the turn on purpose: the stop is sent for it, and the read it aborts is no dropped
 * connection, so nothing says the connection dropped.
 */
export const Stopped: Story = {
  parameters: { queries: [reader, meta(true), [keys.conversations({ case_id: CASE_ID }), null]] },
  beforeEach: () => {
    stoppedTurn = null;
    mockApi([
      [
        /POST \/api\/v1\/conversations\/ask\/stream/,
        (request) => {
          // The stream ends as a real one does when the page aborts its read.
          const open = streaming([
            ["turn", { turn_id: TURN }],
            ["text", { type: "text", delta: "Working" }],
          ])();
          const body = open.body as ReadableStream<Uint8Array>;
          const reader = body.getReader();
          return new Response(
            new ReadableStream({
              start(controller) {
                request.signal.addEventListener("abort", () =>
                  controller.error(new DOMException("The read was aborted.", "AbortError")),
                );
              },
              async pull(controller) {
                const { value, done } = await reader.read();
                if (done) controller.close();
                else controller.enqueue(value);
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      ],
      [
        /POST \/api\/v1\/conversations\/turns\/.*\/stop/,
        (request) => {
          stoppedTurn = new URL(request.url).pathname.split("/")[5] ?? null;
          return json(202, { turn_id: TURN, stopped: true });
        },
      ],
    ]);
  },
  play: async ({ canvasElement }) => {
    const canvas = await askIn(canvasElement);
    await canvas.findByText("Working");
    await userEvent.click(canvas.getByRole("button", { name: "Stop" }));
    await canvas.findByRole("button", { name: "Ask" });
    await waitFor(() => expect(stoppedTurn).toBe(TURN));
    await untilAnswered(/POST \/api\/v1\/conversations\/turns\/.*\/stop/);
    await expect(canvas.queryByRole("alert")).toBeNull();
    await expect(canvas.queryByText(/The connection dropped/)).toBeNull();
    // The live region keeps its last word (f-3).
    await expect(canvas.getByRole("status")).toHaveTextContent("Stopped");
  },
};

/** A refusal from the server shows where the field is, in its words. */
export const Refused: Story = {
  parameters: { queries: [reader, meta(true), [keys.conversations({ case_id: CASE_ID }), null]] },
  beforeEach: () =>
    mockApi([
      [
        /POST \/api\/v1\/conversations\/ask\/stream/,
        streaming([
          [
            "error",
            {
              error: {
                code: "unavailable",
                message: "The assistant could not answer just now. Try again.",
                request_id: "req-1",
              },
            },
          ],
        ]),
      ],
    ]),
  play: async ({ canvasElement }) => {
    const canvas = await askIn(canvasElement);
    await canvas.findByText("The assistant could not answer just now. Try again.");
    // The alert says the refusal's words; the live region keeps that there was no answer (f-3).
    await expect(canvas.getByRole("status")).toHaveTextContent("The assistant could not answer");
  },
};

/** A turn that is stored and ends at once. */
const answeredThenEnded = streaming(
  [
    ["turn", { turn_id: TURN }],
    [
      "done",
      {
        conversation: conversation([])[1],
        turns: [asked("What is missing?"), answer({ id: TURN })],
      },
    ],
  ],
  true,
);
/**
 * The answer's end is said in the live region, which keeps its last word until the next question:
 * here that the assistant answered (quality web f-3).
 */
export const AnnouncesTheAnswerEnded: Story = {
  parameters: { queries: [reader, meta(true), [keys.conversations({ case_id: CASE_ID }), null]] },
  beforeEach: () => mockApi([[/POST \/api\/v1\/conversations\/ask\/stream/, answeredThenEnded]]),
  play: async ({ canvasElement }) => {
    const canvas = await askIn(canvasElement);
    await waitFor(() =>
      expect(canvas.getByRole("status")).toHaveTextContent("The assistant answered"),
    );
  },
};

/**
 * An answer the server holds as still being worked that this tab does not follow, asked in another
 * tab or lost with this one's stream, is followed from its first event and drawn once, with Stop
 * (quality F-1).
 */
export const FollowsAnAnswerWorkedElsewhere: Story = {
  parameters: {
    queries: [
      reader,
      meta(true),
      conversation([
        asked("What is missing?"),
        answer({
          id: TURN,
          status: "running",
          text: "",
          citations: [],
          coverage: null,
          work_log: [],
        }),
      ]),
    ],
  },
  beforeEach: () =>
    mockApi([
      [
        /GET \/api\/v1\/conversations\/turns\/.*\/stream/,
        streaming([
          ["round", { type: "round" }],
          ["text", { type: "text", delta: "The quote is from Acme Ltd." }],
        ]),
      ],
    ]),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText("The quote is from Acme Ltd.", {}, { timeout: 4000 });
    expect(canvas.getAllByText("What is missing?")).toHaveLength(1);
    await canvas.findByRole("button", { name: "Stop" });
    expect(canvas.getByRole("status")).toHaveTextContent("The assistant is answering");
  },
};

/** The conversation as the server holds it while an answer is still being worked. */
const stillWorked = conversation([
  asked("What is missing?"),
  answer({ id: TURN, status: "running", text: "", citations: [], coverage: null, work_log: [] }),
]);
/** `list-conversations` and `get-conversation`, answering the conversation `held` says. */
const readsOf = (held: () => unknown[]): Parameters<typeof mockApi>[0] => [
  [/GET \/api\/v1\/conversations\?/, () => json(200, { items: [held()[1]], next_cursor: null })],
  [/GET \/api\/v1\/conversations\/[^/?]+$/, () => json(200, held()[1])],
];
const turnStream = /GET \/api\/v1\/conversations\/turns\/.*\/stream/;

/**
 * An answer worked elsewhere is followed to its end: its stored answer takes its place, drawn
 * once, the live region says it answered, and the turn is never followed again (quality F-1).
 */
export const FollowsAnAnswerWorkedElsewhereToItsEnd: Story = {
  parameters: { queries: [reader, meta(true), stillWorked] },
  beforeEach: () =>
    mockApi([
      ...readsOf(() => conversation([asked("What is missing?"), answer({ id: TURN })])),
      [
        turnStream,
        streaming(
          [
            ["text", { type: "text", delta: "The quote is from Acme Ltd." }],
            [
              "done",
              {
                conversation: conversation([])[1],
                turns: [asked("What is missing?"), answer({ id: TURN })],
              },
            ],
          ],
          true,
        ),
      ],
    ]),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText(/Based on Case 35 at version 12/, {}, { timeout: 4000 });
    await waitFor(() =>
      expect(canvas.getByRole("status")).toHaveTextContent("The assistant answered"),
    );
    await untilAnswered(turnStream);
    expect(canvas.getAllByText("What is missing?")).toHaveLength(1);
    await expect(canvas.getByRole("button", { name: "Ask" })).toBeVisible();
  },
};

/**
 * This tab's own answer, read again while it is worked, is never followed a second time once it
 * ended, even while the conversation still holds it as being worked (quality F-1).
 */
export const NeverFollowsItsOwnAnswerAgain: Story = {
  parameters: { queries: [reader, meta(true), [keys.conversations({ case_id: CASE_ID }), null]] },
  render: (args) => (
    <>
      <KeepClient />
      <Conversation {...args} />
    </>
  ),
  beforeEach: () =>
    mockApi([
      ...readsOf(() => stillWorked),
      [/POST \/api\/v1\/conversations\/ask\/stream/, answeredThenEnded],
      [turnStream, streaming([["text", { type: "text", delta: "Again." }]])],
    ]),
  play: async ({ canvasElement }) => {
    const canvas = await askIn(canvasElement);
    await waitFor(() =>
      expect(canvas.getByRole("status")).toHaveTextContent("The assistant answered"),
    );
    await untilAnswered(/GET \/api\/v1\/conversations\/[^/?]+$/);
    await expect(canvas.getByRole("status")).toHaveTextContent("The assistant answered");
    await expect(canvas.queryByText("Again.")).toBeNull();
  },
};

/**
 * An answer worked elsewhere that the server no longer follows, as one asked without its stream or
 * after a restart, says so rather than seeming worked forever (quality F-1).
 */
export const AnswerNoLongerFollowedHere: Story = {
  parameters: { queries: [reader, meta(true), stillWorked] },
  beforeEach: () =>
    mockApi([
      ...readsOf(() => stillWorked),
      [
        turnStream,
        () => json(404, failure("not_found", "That answer is no longer being followed.")),
      ],
    ]),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText(
      "This answer is no longer being followed here. It shows here once it ends.",
      {},
      { timeout: 4000 },
    );
    expect(canvas.getAllByText("What is missing?")).toHaveLength(1);
  },
};

/** The same answer on a phone. */
export const AnsweredOnAPhone: Story = { ...Answered, globals: phone };

/** After reading outside text: it says so, and what it was asked to do waits as Drafts. */
export const OutsideText: StoryObj<typeof AssistantAnswer> = {
  render: () => (
    <AssistantAnswer
      scope={scope}
      turn={answer({
        read_outside_text: true,
        outside_text:
          "It read text written outside your organization, so what it proposes waits for you.",
        citations: [
          {
            start: 0,
            end: 26,
            sources: [
              { ...evidenceSource, outside_author: "Dana Reyes of Ferncliff Housing Alliance" },
            ],
          },
        ],
        drafts: [
          {
            id: "0190a000-0000-7000-8000-00000000d001",
            operation: "create-comment",
            confirmation: "Add a comment to Case 35.",
          },
        ],
      })}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText(/It read text written outside your organization, so what it proposes/);
    await canvas.findByText(/written outside your organization by Dana Reyes/);
    await canvas.findByRole("link", { name: "Add a comment to Case 35." });
  },
};

/** An answer that cites another case cannot be shared on this one, and says why. */
export const ShareStopped: StoryObj<typeof AssistantAnswer> = {
  render: () => (
    <AssistantAnswer
      scope={scope}
      turn={answer({
        share: {
          allowed: false,
          blocker: "It cites Case 12, which not every reader of this case may read.",
        },
      })}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText("It cites Case 12, which not every reader of this case may read.");
    expect(canvas.queryByRole("button", { name: "Share this answer" })).toBeNull();
  },
};

/** Presses Share this answer: the answer's canvas, and the dialog that asks first. */
async function openShare(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  await userEvent.click(await canvas.findByRole("button", { name: "Share this answer" }));
  const asked = await within(document.body).findByRole("alertdialog", {
    name: "Share this answer on the case?",
  });
  return { canvas, asked };
}

/** Sharing asks first, saying who will read it, and posts it as the reader's comment. */
export const Sharing: StoryObj<typeof AssistantAnswer> = {
  render: () => <AssistantAnswer scope={scope} turn={answer()} />,
  beforeEach: () =>
    mockApi([
      [
        /POST \/api\/v1\/comments/,
        (_r, body) => json(201, comment(1, { body: String(body.body) })),
      ],
    ]),
  play: async ({ canvasElement }) => {
    const { canvas, asked } = await openShare(canvasElement);
    await expect(asked).toHaveAccessibleDescription(
      /Everyone who can read the case will see it, as yours/,
    );
    await userEvent.click(within(asked).getByRole("button", { name: "Share" }));
    await canvas.findByText("Shared as your comment.");
  },
};

/** Each share sent, its id and its idempotency key. */
const shares: { id: unknown; key: string | null }[] = [];

/**
 * The connection drops before Share's answer (the send and its one retry): the dialog says so, and
 * Share again sends the same comment, the same id under the same key, which the server replays
 * rather than posting twice (f-6).
 */
export const ShareAfterADroppedAnswer: StoryObj<typeof AssistantAnswer> = {
  render: () => <AssistantAnswer scope={scope} turn={answer()} />,
  beforeEach: () => {
    shares.length = 0;
    mockApi([
      [
        /POST \/api\/v1\/comments/,
        (request, body) => {
          shares.push({ id: body.id, key: request.headers.get("idempotency-key") });
          if (shares.length <= 2) throw new TypeError("Failed to fetch");
          return json(201, comment(1, { body: String(body.body) }));
        },
      ],
    ]);
  },
  play: async ({ canvasElement }) => {
    const { canvas, asked } = await openShare(canvasElement);
    await userEvent.click(within(asked).getByRole("button", { name: "Share" }));
    await within(asked).findByRole("alert", {}, { timeout: 4000 });
    await expect(shares).toHaveLength(2);
    await userEvent.click(within(asked).getByRole("button", { name: "Share" }));
    await canvas.findByText("Shared as your comment.");
    await expect(shares).toHaveLength(3);
    await expect(new Set(shares.map((s) => s.id)).size).toBe(1);
    await expect(new Set(shares.map((s) => s.key)).size).toBe(1);
  },
};

/**
 * A Policy version a decision cites belongs to no case and opens on its own page, never "Source
 * unavailable" (wave 6 fix phase, P2, P3); only a source the reader can no longer read is unavailable.
 */
export const PolicySource: StoryObj<typeof AssistantAnswer> = {
  render: () => (
    <AssistantAnswer
      scope={scope}
      turn={answer({
        citations: [
          {
            start: 0,
            end: 26,
            sources: [
              {
                ...evidenceSource,
                target_kind: "policy_version",
                target_version: 3,
                label: "Purchasing policy, version 3",
                case_id: null,
                href: "/projects/operations/policies/purchasing/versions/3",
              },
              { ...evidenceSource, target_id: "gone", standing: "unavailable" },
            ],
          },
        ],
      })}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const link = await canvas.findByRole("link", {
      name: "Policy version: Purchasing policy, version 3",
    });
    await expect(link).toHaveAttribute(
      "href",
      "/projects/operations/policies/purchasing/versions/3",
    );
    expect(canvas.getAllByText("Source unavailable")).toHaveLength(1);
  },
};

/** A source replaced since names what replaced it; one deleted since reads "Source unavailable". */
export const StaleSources: StoryObj<typeof AssistantAnswer> = {
  render: () => (
    <AssistantAnswer
      scope={scope}
      turn={answer({
        citations: [
          {
            start: 0,
            end: 26,
            sources: [
              { ...evidenceSource, standing: "superseded", newer_label: "Desk quote, version 3" },
            ],
          },
          {
            start: 27,
            end: 54,
            sources: [{ ...evidenceSource, target_kind: "comment", standing: "unavailable" }],
          },
        ],
      })}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText(/Desk quote, version 3/);
    await canvas.findByText("Source unavailable");
  },
};
