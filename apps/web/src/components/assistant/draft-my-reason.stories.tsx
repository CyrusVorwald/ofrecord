import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { json } from "@/testing/fixtures";
import { mockApi, requirementOf, storyCase } from "@/testing/stories";
import { DraftMyReason } from "./draft-my-reason";

const detail = storyCase();
const meta = (assistant: boolean) => [
  keys.meta(),
  { features: { assistant }, api_versions: {}, operations: [], toolsets: [], release: "dev" },
];

export default {
  title: "Assistant/Draft my reason",
  component: DraftMyReason,
  args: { detail, requirement: requirementOf(detail, "budget") },
  parameters: { queries: [meta(true)] },
} satisfies Meta<typeof DraftMyReason>;
type Story = StoryObj<typeof DraftMyReason>;

const menu = () => within(document.body).findByRole("menu");
/** Waits for the menu and its focus guards to go, as they do once an item is chosen. */
const closed = () =>
  waitFor(() =>
    expect(document.body.querySelector("[data-base-ui-focus-guard], [role=menu]")).toBeNull(),
  );

/** Opens the menu and chooses Approve, as a reader does. */
async function chooseApprove(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  await userEvent.click(await canvas.findByRole("button", { name: "Draft my reason" }));
  await userEvent.click(within(await menu()).getByRole("menuitem", { name: "For Approve" }));
  return canvas;
}

/** Offered for each Outcome the reader may choose: the reader picks it, the assistant writes why. */
export const Offered: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(
      await within(canvasElement).findByRole("button", { name: "Draft my reason" }),
    );
    const items = within(await menu())
      .getAllByRole("menuitem")
      .map((i) => i.textContent);
    expect(items).toEqual(["For Approve", "For Return", "For Reject"]);
  },
};

/** "Drafting" until the server answers; nothing is decided or prefilled before then. */
export const Drafting: Story = {
  beforeEach: () =>
    mockApi([[/POST \/api\/v1\/conversations\/ask/, () => new Promise<Response>(() => {})]]),
  play: async ({ canvasElement }) => {
    const canvas = await chooseApprove(canvasElement);
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Drafting" })).toHaveAttribute("aria-busy", "true"),
    );
    await closed();
  },
};

/** The assistant made no Draft: the reason it could not, in the server's words. */
export const NoDraft: Story = {
  beforeEach: () =>
    mockApi([
      [
        /POST \/api\/v1\/conversations\/ask/,
        () =>
          json(201, {
            conversation: {
              id: "0190a000-0000-7000-8000-00000000c001",
              scope: { kind: "case", project_id: detail.case.project_id, case_id: detail.case.id },
              title: "Draft my reason for Approve.",
              updated_at: "2026-10-15T12:00:00.000Z",
            },
            turns: [
              {
                id: "0190a000-0000-7000-8000-00000000a002",
                role: "assistant",
                text: "Approved.",
                citations: [],
                coverage: null,
                work_log: [
                  {
                    operation: "decide",
                    sentence: "Could not: The case changed since you last saw it.",
                    outcome: "refused",
                    ids: [],
                    ms: 3,
                  },
                ],
                drafts: [],
                read_outside_text: false,
                share: null,
                model: null,
                worked_ms: 900,
                created_at: "2026-10-15T12:00:00.000Z",
              },
            ],
          }),
      ],
    ]),
  play: async ({ canvasElement }) => {
    const canvas = await chooseApprove(canvasElement);
    await canvas.findByText("Could not: The case changed since you last saw it.");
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
