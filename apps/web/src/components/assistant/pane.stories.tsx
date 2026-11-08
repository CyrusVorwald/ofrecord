import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ComponentProps, useState } from "react";
import { expect, fireEvent, fn, spyOn, userEvent, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { forgetBrowser } from "@/lib/remembered";
import { CASE_ID, mockApi, PROJECT_ID, phone, session, storyCase, wide } from "@/testing/stories";
import { WithAssistant } from "./assistant-panel";

const meta = [
  keys.meta(),
  { features: { assistant: true }, api_versions: {}, operations: [], toolsets: [], release: "dev" },
];

export default {
  title: "Assistant/Pane",
  component: WithAssistant,
  args: {
    scope: { kind: "case", project_id: PROJECT_ID, case_id: CASE_ID },
    title: "Case 35",
    open: true,
    onOpenChange: fn(),
    children: <p className="p-6">The case page stays live beside the assistant.</p>,
  },
  parameters: {
    layout: "fullscreen",
    queries: [meta, [keys.conversations({ case_id: CASE_ID }), null]],
  },
  decorators: [
    (Story) => (
      <div className="flex h-dvh">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof WithAssistant>;
type Story = StoryObj<typeof WithAssistant>;

/** Beside the page from 768 px: resized from its edge by the arrow keys, closed from its head. */
export const Pane: Story = {
  globals: wide,
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await canvas.findByText("The case page stays live beside the assistant.");
    const pane = canvas.getByRole("complementary", { name: "Ask about Case 35" });
    const edge = within(pane).getByRole("separator", { name: "Resize the assistant" });
    const before = Number(edge.getAttribute("aria-valuenow"));
    edge.focus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect(Number(edge.getAttribute("aria-valuenow"))).toBe(Math.min(640, before + 16));
    await userEvent.click(within(pane).getByRole("button", { name: "Close the assistant" }));
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
  },
};

/** The pane's edge, once the pane shows. */
async function edgeOf(canvasElement: HTMLElement) {
  const pane = within(
    await within(canvasElement).findByRole("complementary", { name: "Ask about Case 35" }),
  );
  return pane.getByRole("separator", { name: "Resize the assistant" });
}

/** The pane's edge, ready for a synthetic drag, its width as it is read, and the width at first. */
async function draggableEdge(canvasElement: HTMLElement) {
  const edge = await edgeOf(canvasElement);
  // A synthetic pointer is not an active one, which capture needs.
  edge.setPointerCapture = () => {};
  const width = () => Number(edge.getAttribute("aria-valuenow"));
  return { edge, width, from: width() };
}

/**
 * A drag the browser cancels, as a touch it takes for a pan, lets go: the edge hears no more moves,
 * and the pane keeps the width it had (runtime R2-19). A touch drag is the page's, not a pan.
 */
export const CancelledDrag: Story = {
  globals: wide,
  beforeEach: () => forgetBrowser(),
  play: async ({ canvasElement }) => {
    const { edge, width, from } = await draggableEdge(canvasElement);
    fireEvent.pointerDown(edge, { pointerId: 1, clientX: 600 });
    fireEvent.pointerMove(edge, { pointerId: 1, clientX: 560 });
    await waitFor(() => expect(width()).toBe(from + 40));
    fireEvent.pointerCancel(edge, { pointerId: 1 });
    fireEvent(edge, new PointerEvent("lostpointercapture", { pointerId: 1 }));
    fireEvent.pointerMove(edge, { pointerId: 1, clientX: 460 });
    await expect(width()).toBe(from + 40);
    await expect(getComputedStyle(edge).touchAction).toBe("none");
  },
};

/**
 * A drag keeps the pane's width once, as it ends, not at every move: the width shown follows the
 * pointer, and what is kept for the next visit is the last one.
 */
export const KeepsTheWidthOnceADragEnds: Story = {
  globals: wide,
  parameters: {
    queries: [meta, [keys.conversations({ case_id: CASE_ID }), null], [keys.session(), session()]],
  },
  beforeEach: () => forgetBrowser(),
  play: async ({ canvasElement }) => {
    const { edge, width, from } = await draggableEdge(canvasElement);
    const setItem = spyOn(Storage.prototype, "setItem");
    const widthsKept = () =>
      setItem.mock.calls.filter(([key]) => String(key).includes("assistant.width"));
    fireEvent.pointerDown(edge, { pointerId: 1, clientX: 600 });
    fireEvent.pointerMove(edge, { pointerId: 1, clientX: 590 });
    fireEvent.pointerMove(edge, { pointerId: 1, clientX: 580 });
    fireEvent.pointerMove(edge, { pointerId: 1, clientX: 570 });
    await waitFor(() => expect(width()).toBe(from + 30));
    await expect(widthsKept()).toEqual([]);
    fireEvent(edge, new PointerEvent("lostpointercapture", { pointerId: 1 }));
    await expect(widthsKept().map(([, value]) => value)).toEqual([String(from + 30)]);
  },
};

/**
 * Under a coarse pointer, as a tablet's from 768 px, the pane's edge is 24 px wide, so a finger
 * can take it; under a mouse it stays 8 px.
 */
export const WideEdgeUnderTouch: Story = {
  tags: ["touch"],
  globals: wide,
  play: async ({ canvasElement }) => {
    const edge = await edgeOf(canvasElement);
    await expect(edge.getBoundingClientRect().width).toBe(24);
  },
};

/** The ring's colour as the browser computes it, read from an element painted with it. */
function ringColour() {
  const probe = document.createElement("div");
  probe.style.backgroundColor = "var(--ring)";
  document.body.append(probe);
  const colour = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return colour;
}

const transparent = "rgba(0, 0, 0, 0)";

/** What is painted of the edge: its own background, or its `::before`'s where that is coloured. */
function paintedOf(edge: HTMLElement) {
  const before = getComputedStyle(edge, "::before");
  if (before.content !== "none" && before.backgroundColor !== transparent)
    return { width: Number.parseFloat(before.width), colour: before.backgroundColor };
  return {
    width: edge.getBoundingClientRect().width,
    colour: getComputedStyle(edge).backgroundColor,
  };
}

/** Tabs until the edge has focus, as a keyboard reaches it. */
async function tabTo(edge: HTMLElement) {
  for (let i = 0; i < 20 && document.activeElement !== edge; i++) await userEvent.tab();
  await expect(edge).toHaveFocus();
}

/** Focused from the keyboard under a mouse, the edge shows as an 8 px line in the ring's colour. */
export const FocusedEdge: Story = {
  globals: wide,
  play: async ({ canvasElement }) => {
    const edge = await edgeOf(canvasElement);
    await tabTo(edge);
    await waitFor(() => expect(paintedOf(edge)).toEqual({ width: 8, colour: ringColour() }));
  },
};

/**
 * Under a coarse pointer the focused edge shows as with a mouse, an 8 px line in the ring's colour
 * centred on the border, while a finger still takes it 24 px wide (quality web-9b, 8).
 */
export const FocusedEdgeUnderTouch: Story = {
  tags: ["touch"],
  globals: wide,
  play: async ({ canvasElement }) => {
    const edge = await edgeOf(canvasElement);
    await tabTo(edge);
    await waitFor(() => expect(getComputedStyle(edge).backgroundColor).toBe(transparent));
    const before = getComputedStyle(edge, "::before");
    await expect(Number.parseFloat(before.width)).toBe(8);
    await expect(before.backgroundColor).toBe(ringColour());
    await expect(edge.getBoundingClientRect().width).toBe(24);
  },
};

/** On a phone, a sheet over the page instead of a pane beside it. */
export const PhoneSheet: Story = {
  globals: phone,
  play: async () => {
    await within(document.body).findByRole("dialog", { name: "Ask about Case 35" });
  },
};

/**
 * An empty conversation offers questions from the case as it stands (CMP-11): here a step waits on
 * the reader. Pressing one puts its words in the box and focuses it; nothing is asked until Ask.
 */
export const SuggestedQuestions: Story = {
  globals: wide,
  parameters: {
    queries: [
      meta,
      [keys.conversations({ case_id: CASE_ID }), null],
      [keys.caseDetail(CASE_ID), storyCase({ evaluation: { waitingOnYou: ["approval"] } })],
    ],
  },
  play: async ({ canvasElement }) => {
    const pane = within(
      await within(canvasElement).findByRole("complementary", { name: "Ask about Case 35" }),
    );
    const offered = await pane.findByRole("list", { name: "Suggested questions" });
    await expect(
      within(offered)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual([
      "Summarize this case.",
      "What should I check before I decide?",
      "What does this case still need?",
    ]);
    await userEvent.click(
      within(offered).getByRole("button", { name: "What does this case still need?" }),
    );
    const box = pane.getByRole("textbox", { name: "Ask the assistant" });
    await expect(box).toHaveValue("What does this case still need?");
    await expect(box).toHaveFocus();
    // Nothing was asked: the questions are still offered, and no answer is being followed.
    await expect(pane.getByRole("list", { name: "Suggested questions" })).toBeVisible();
    await expect(pane.queryByLabelText("The assistant is answering")).toBeNull();
  },
};

const OTHER_CASE_ID = "0190a000-0000-7000-8000-000000000036";
const TURN = "0190a000-0000-7000-8000-00000000f001";

/** A server-sent stream of `events` in one piece, each with its sequence as its id, left open. */
function streaming(events: [string, unknown][], from = 0) {
  const lines = events.map(
    ([name, data], i) => `event: ${name}\nid: ${from + i}\ndata: ${JSON.stringify(data)}\n\n`,
  );
  const sent = new TextEncoder().encode(lines.join(""));
  const body = new ReadableStream({ start: (controller) => controller.enqueue(sent) });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

/** What the page asked again on coming back to the turn: from the last event it heard. */
let cameBackFrom: string | null = null;

/** The pane on Case 35, and a link on the page that moves it to Case 36 and back. */
function MovingPane(args: ComponentProps<typeof WithAssistant>) {
  const [other, setOther] = useState(false);
  return (
    <WithAssistant
      {...args}
      scope={{ kind: "case", project_id: PROJECT_ID, case_id: other ? OTHER_CASE_ID : CASE_ID }}
      title={other ? "Case 36" : "Case 35"}
    >
      <button type="button" className="m-6" onClick={() => setOther((now) => !now)}>
        {other ? "Back to Case 35" : "Go to Case 36"}
      </button>
    </WithAssistant>
  );
}

/**
 * Moving to another case mid-answer shows that case's own conversation, with no answer followed
 * and an empty box (sweep web f-1); moving back comes back to the turn still being worked, from
 * the last event heard, since the followed turn is kept per case in the tab.
 */
export const MovesToAnotherCaseMidAnswer: Story = {
  globals: wide,
  parameters: {
    queries: [
      meta,
      [keys.conversations({ case_id: CASE_ID }), null],
      [keys.conversations({ case_id: OTHER_CASE_ID }), null],
      // The followed turn is kept for the reader, whom the session names.
      [keys.session(), session()],
    ],
  },
  render: (args) => <MovingPane {...args} />,
  beforeEach: () => {
    forgetBrowser();
    cameBackFrom = null;
    mockApi([
      [
        /POST \/api\/v1\/conversations\/ask\/stream/,
        () =>
          streaming([
            ["turn", { turn_id: TURN }],
            ["round", { type: "round" }],
            ["text", { type: "text", delta: "The quote is from " }],
          ]),
      ],
      [
        /GET \/api\/v1\/conversations\/turns\/.*\/stream/,
        (request) => {
          cameBackFrom = request.headers.get("last-event-id");
          return streaming([["snapshot", { text: "The quote is from Acme Ltd.", work: [] }]], 3);
        },
      ],
    ]);
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const first = within(await canvas.findByRole("complementary", { name: "Ask about Case 35" }));
    await userEvent.type(first.getByRole("textbox", { name: "Ask the assistant" }), "Who quoted?");
    await userEvent.click(first.getByRole("button", { name: "Ask" }));
    await first.findByText("The quote is from");
    await userEvent.click(canvas.getByRole("button", { name: "Go to Case 36" }));
    const other = within(await canvas.findByRole("complementary", { name: "Ask about Case 36" }));
    await expect(other.getByRole("textbox", { name: "Ask the assistant" })).toHaveValue("");
    await expect(other.queryByLabelText("The assistant is answering")).toBeNull();
    await expect(other.queryByText("Who quoted?")).toBeNull();
    await expect(other.getByRole("button", { name: "Ask" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Back to Case 35" }));
    const back = within(await canvas.findByRole("complementary", { name: "Ask about Case 35" }));
    await back.findByText("The quote is from Acme Ltd.", {}, { timeout: 4000 });
    await expect(back.getByText("Who quoted?")).toBeVisible();
    await waitFor(() => expect(cameBackFrom).not.toBeNull());
  },
};
