import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { json } from "@/testing/fixtures";
import {
  assistantMeta,
  assistantUnavailable,
  menuClosed,
  mockApi,
  openMenu,
  requirementOf,
  storyCase,
} from "@/testing/stories";
import { DraftMyReason } from "./draft-my-reason";

const detail = storyCase();

export default {
  title: "Assistant/Draft my reason",
  component: DraftMyReason,
  args: { detail, requirement: requirementOf(detail, "budget") },
  parameters: { queries: [assistantMeta(true)] },
} satisfies Meta<typeof DraftMyReason>;
type Story = StoryObj<typeof DraftMyReason>;

/** Opens the menu and chooses Approve, as a reader does. */
async function chooseApprove(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  await userEvent.click(await canvas.findByRole("button", { name: "Draft my reason" }));
  await userEvent.click(within(await openMenu()).getByRole("menuitem", { name: "For Approve" }));
  return canvas;
}

/** Offered for each Outcome the reader may choose: the reader picks it, the assistant writes why. */
export const Offered: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(
      await within(canvasElement).findByRole("button", { name: "Draft my reason" }),
    );
    const items = within(await openMenu())
      .getAllByRole("menuitem")
      .map((i) => i.textContent);
    expect(items).toEqual(["For Approve", "For Return", "For Reject"]);
  },
};

/**
 * While files are missing, an Outcome that would complete it cannot record, so its reason is not
 * offered; the others are (clarity critique, requester: "Could not: Quote is not ready").
 */
export const NotForABlockedOutcome: Story = {
  args: {
    requirement: {
      ...requirementOf(detail, "budget"),
      evidence: {
        ...requirementOf(detail, "budget").evidence,
        missing: ["Sentinel the quote is missing."],
      },
    },
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(
      await within(canvasElement).findByRole("button", { name: "Draft my reason" }),
    );
    const items = within(await openMenu())
      .getAllByRole("menuitem")
      .map((i) => i.textContent);
    expect(items).toEqual(["For Return", "For Reject"]);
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
    await menuClosed();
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
                outside_text: null,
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
    await menuClosed();
  },
};

/** No text completion here: the control is not offered at all. */
export const Unavailable: Story = assistantUnavailable;
