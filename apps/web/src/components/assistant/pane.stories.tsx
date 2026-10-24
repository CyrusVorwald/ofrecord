import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { CASE_ID, PROJECT_ID, phone, storyCase, wide } from "@/testing/stories";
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
