import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import type { Turn } from "@/lib/assistant";
import { keys } from "@/lib/keys";
import { json } from "@/testing/fixtures";
import { CASE_ID, mockApi, PROJECT_ID } from "@/testing/stories";
import { PageSelectionActions } from "./page-selection";

const at = {
  project_id: PROJECT_ID,
  case_id: CASE_ID,
  page_id: "0190a000-0000-7000-8000-00000000e001",
};
const meta = (assistant: boolean) => [
  keys.meta(),
  { features: { assistant }, api_versions: {}, operations: [], toolsets: [], release: "dev" },
];
const paragraph = { id: "b1", heading: false };

export default {
  title: "Assistant/Page selection actions",
  component: PageSelectionActions,
  args: {
    at,
    projectSlug: "purchasing",
    selected: () => paragraph,
    beforeAsk: fn(async () => {}),
    onAnswered: fn(),
  },
  parameters: { queries: [meta(true)] },
} satisfies Meta<typeof PageSelectionActions>;
type Story = StoryObj<typeof PageSelectionActions>;

const turn = (fields: Partial<Turn>): Turn => ({
  id: "0190a000-0000-7000-8000-00000000a002",
  role: "assistant",
  text: "",
  citations: [],
  coverage: null,
  work_log: [],
  drafts: [],
  read_outside_text: false,
  share: null,
  model: null,
  worked_ms: 900,
  created_at: "2026-10-15T12:00:00.000Z",
  ...fields,
});
const answering = (answer: Turn) =>
  mockApi([
    [
      /POST \/api\/v1\/conversations\/ask/,
      () =>
        json(201, {
          conversation: {
            id: "0190a000-0000-7000-8000-00000000c001",
            scope: { kind: "case", project_id: PROJECT_ID, case_id: CASE_ID },
            title: "Shorten this part of the page.",
            updated_at: "2026-10-15T12:00:00.000Z",
          },
          turns: [answer],
        }),
    ],
  ]);

const menu = () => within(document.body).findByRole("menu");
/** Waits for the menu and its focus guards to go, as they do once an item is chosen. */
const closed = () =>
  waitFor(() =>
    expect(document.body.querySelector("[data-base-ui-focus-guard], [role=menu]")).toBeNull(),
  );
async function choose(canvasElement: HTMLElement, name: string) {
  const canvas = within(canvasElement);
  await userEvent.click(await canvas.findByRole("button", { name: "Ask" }));
  await userEvent.click(within(await menu()).getByRole("menuitem", { name }));
  return canvas;
}

/** In a paragraph: shorten it or find what supports it; drafting a section needs a heading. */
export const InAParagraph: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: "Ask" }));
    const items = within(await menu()).getAllByRole("menuitem");
    expect(items.map((i) => [i.textContent, i.getAttribute("aria-disabled") === "true"])).toEqual([
      ["Shorten this", false],
      ["Draft this section", true],
      ["Find what supports this", false],
    ]);
  },
};

/** Under a heading, every action is offered. */
export const OnAHeading: Story = {
  args: { selected: () => ({ id: "h1", heading: true }) },
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: "Ask" }));
    const items = within(await menu()).getAllByRole("menuitem");
    expect(items.every((i) => i.getAttribute("aria-disabled") !== "true")).toBe(true);
  },
};

/** The cursor is in no paragraph or heading: nothing to act on. */
export const NothingSelected: Story = {
  args: { selected: () => null },
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: "Ask" }));
    const items = within(await menu()).getAllByRole("menuitem");
    expect(items.every((i) => i.getAttribute("aria-disabled") === "true")).toBe(true);
  },
};

/** "Asking" until the server answers; nothing changes on the page before then. */
export const Asking: Story = {
  beforeEach: () =>
    mockApi([[/POST \/api\/v1\/conversations\/ask/, () => new Promise<Response>(() => {})]]),
  play: async ({ canvasElement, args }) => {
    const canvas = await choose(canvasElement, "Shorten this");
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Asking" })).toHaveAttribute("aria-busy", "true"),
    );
    expect(args.beforeAsk).toHaveBeenCalled();
    await closed();
  },
};

/** A shorter passage came back as the reader's own suggestion, waiting under Suggestions. */
export const Suggested: Story = {
  beforeEach: () =>
    answering(
      turn({
        text: "Two quotes are needed above 10,000.",
        drafts: [
          {
            id: "0190a000-0000-7000-8000-00000000d001",
            operation: "save-page-revision",
            confirmation: "Save the page.",
          },
        ],
      }),
    ),
  play: async ({ canvasElement, args }) => {
    const canvas = await choose(canvasElement, "Shorten this");
    await canvas.findByText("The assistant suggested a change. It waits under Suggestions.");
    expect(args.onAnswered).toHaveBeenCalled();
    await closed();
  },
};

/** Finding support answers in place, cited, and suggests no change. */
export const Answered: Story = {
  beforeEach: () =>
    answering(
      turn({
        text: "The desk quote supports the amount.",
        citations: [
          {
            start: 4,
            end: 14,
            sources: [
              {
                kind: "evidence",
                id: "0190a000-0000-7000-8000-00000000f001",
                version: 2,
                hash: "0".repeat(64),
                label: "Desk quote, version 2",
                case_id: CASE_ID,
                project_id: PROJECT_ID,
                outside_author: null,
                standing: "current",
                newer_label: null,
              },
            ],
          },
        ],
      }),
    ),
  play: async ({ canvasElement }) => {
    const canvas = await choose(canvasElement, "Find what supports this");
    await canvas.findByRole("article", { name: "Answer from the assistant" });
    await canvas.findByRole("link", { name: "Evidence: Desk quote, version 2" });
    await closed();
  },
};

/** No change came back: the reason, in the server's words. */
export const NothingSuggested: Story = {
  beforeEach: () =>
    answering(
      turn({
        work_log: [
          {
            operation: "save-page-revision",
            sentence: "Could not: someone saved this page while you wrote.",
            outcome: "refused",
            ids: [],
            ms: 3,
          },
        ],
      }),
    ),
  play: async ({ canvasElement }) => {
    const canvas = await choose(canvasElement, "Shorten this");
    await canvas.findByText("Could not: someone saved this page while you wrote.");
    await closed();
  },
};

/** No text completion here: the control is not offered at all. */
export const Unavailable: Story = {
  parameters: { queries: [meta(false)] },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector("button")).toBeNull());
  },
};
