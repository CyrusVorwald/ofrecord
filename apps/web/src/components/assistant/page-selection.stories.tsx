import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import type { Turn } from "@/lib/assistant";
import { json } from "@/testing/fixtures";
import {
  assistantMeta,
  assistantUnavailable,
  CASE_ID,
  menuClosed,
  mockApi,
  openMenu,
  PROJECT_ID,
} from "@/testing/stories";
import { PageSelectionActions } from "./page-selection";

const at = {
  project_id: PROJECT_ID,
  case_id: CASE_ID,
  page_id: "0190a000-0000-7000-8000-00000000e001",
};
const paragraph = { id: "b1", heading: false };

export default {
  title: "Assistant/Page selection actions",
  component: PageSelectionActions,
  args: {
    at,
    selected: () => paragraph,
    beforeAsk: fn(async () => true),
    onAnswered: fn(),
  },
  parameters: { queries: [assistantMeta(true)] },
} satisfies Meta<typeof PageSelectionActions>;
type Story = StoryObj<typeof PageSelectionActions>;

const turn = (fields: Partial<Turn>): Turn => ({
  id: "0190a000-0000-7000-8000-00000000a002",
  role: "assistant",
  status: "completed",
  text: "",
  citations: [],
  coverage: null,
  work_log: [],
  drafts: [],
  read_outside_text: false,
  outside_text: null,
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

async function choose(canvasElement: HTMLElement, name: string) {
  const canvas = within(canvasElement);
  await userEvent.click(await canvas.findByRole("button", { name: "Suggest" }));
  await userEvent.click(within(await openMenu()).getByRole("menuitem", { name }));
  return canvas;
}

/** In a paragraph: shorten it or find what supports it; drafting a section needs a heading. */
export const InAParagraph: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: "Suggest" }));
    const items = within(await openMenu()).getAllByRole("menuitem");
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
    await userEvent.click(await within(canvasElement).findByRole("button", { name: "Suggest" }));
    const items = within(await openMenu()).getAllByRole("menuitem");
    expect(items.every((i) => i.getAttribute("aria-disabled") !== "true")).toBe(true);
  },
};

/** The cursor is in no paragraph or heading: nothing to act on. */
export const NothingSelected: Story = {
  args: { selected: () => null },
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: "Suggest" }));
    const items = within(await openMenu()).getAllByRole("menuitem");
    expect(items.every((i) => i.getAttribute("aria-disabled") === "true")).toBe(true);
  },
};

/** "Suggesting" until the server answers; nothing changes on the page before then. */
export const Asking: Story = {
  beforeEach: () =>
    mockApi([[/POST \/api\/v1\/conversations\/ask/, () => new Promise<Response>(() => {})]]),
  play: async ({ canvasElement, args }) => {
    const canvas = await choose(canvasElement, "Shorten this");
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Suggesting" })).toHaveAttribute(
        "aria-busy",
        "true",
      ),
    );
    expect(args.beforeAsk).toHaveBeenCalled();
    await menuClosed();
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
    await menuClosed();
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
                target_kind: "evidence",
                target_id: "0190a000-0000-7000-8000-00000000f001",
                target_version: null,
                target_block_id: null,
                hash: "0".repeat(64),
                label: "Desk quote, version 2",
                case_id: CASE_ID,
                project_id: PROJECT_ID,
                outside_author: null,
                standing: "current",
                newer_label: null,
                href: `/projects/purchasing/cases/${CASE_ID}?tab=evidence`,
                moment: null,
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
    await menuClosed();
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
    await menuClosed();
  },
};

/** No text completion here: the control is not offered at all. */
export const Unavailable: Story = assistantUnavailable;
